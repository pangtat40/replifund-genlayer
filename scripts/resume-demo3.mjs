// Finish RepliFund demo after a transient Studionet RPC HTML error
// interrupted resume-demo2 during challenge_report (the challenge tx
// landed: report 5 is CHALLENGED with bond posted). Remaining paths:
//   adjudicate challenge -> OVERTURN -> expiry refund
//   NOT_REPLICATED -> expiry refund; cancel before reports.
// Final contract balance must be 0. Writes deploy/production.json.
import { writeFileSync, mkdirSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const BOND = GEN / 5n;
const address = "0xFAE32DE91B9e183FEb9bC392e7042516F90B5b13";
const deployHash = "0x80c0ff4688ac5eb2853c4a43210d8eb5c378f8d1cc90ac4cd0011f7ab54166bd";

function actor(name) {
  const account = createAccount();
  return { name, account, client: createClient({ chain: studionet, account }) };
}
const sponsor = actor("sponsor");
const researcher = actor("researcher");
const readClient = createClient({ chain: studionet });

async function fund(a, gen) {
  const res = await fetch(RPC, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount",
      params: [a.account.address, Number(gen * GEN)] }),
  }).then((r) => r.json());
  if (res.error) throw new Error("faucet failed: " + JSON.stringify(res.error));
  console.log(`funded ${a.name} ${a.account.address} with ${gen} GEN`);
}
for (const a of [sponsor, researcher]) await fund(a, 30n);

async function send(a, label, call) {
  const estimate = await a.client.estimateTransactionFeesForWrite(call);
  const hash = await a.client.writeContract({
    ...call, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue },
  });
  const tx = await a.client.waitForFinalization({ hash, interval: 3000, retries: 160 });
  if (!isSuccessful(tx)) throw new Error(`${label} failed: ${tx.statusName}`);
  console.log(`${a.name} ${label} OK ${hash}`);
  return tx;
}
const read = (functionName, args = []) =>
  readClient.readContract({ address, functionName, args });
const fmt = (wei) => `${Number(BigInt(wei)) / 1e18} GEN`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CLAIM = "The Example Domain page states the domain is for use in " +
  "illustrative examples in documents, usable without prior coordination.";
const CRITERIA = "REPLICATED when the report page itself states the domain " +
  "is for use in illustrative examples in documents. PARTIAL when the " +
  "report page mentions an example domain but omits that purpose. " +
  "NOT_REPLICATED when the report page contradicts that purpose or is " +
  "unrelated. INCONCLUSIVE when the report page cannot be fetched or " +
  "contains no replication evidence at all.";

async function expire(bid) {
  const state = await read("get_bounty", [bid]);
  if (state.status !== "OPEN") { console.log(`bounty ${bid} already ${state.status}`); return; }
  const waitMs = Number(state.deadline) * 1000 - Date.now() + 5000;
  if (waitMs > 0) { console.log(`waiting ${Math.ceil(waitMs / 1000)}s for bounty ${bid} deadline…`); await sleep(waitMs); }
  await send(sponsor, `expire_bounty ${bid}`, {
    address, functionName: "expire_bounty", args: [bid],
  });
}

// --- adjudicate the landed challenge on report 5 ------------------------------
{
  const rep = await read("get_report", [5]);
  console.log("report 5 before adjudication:", rep.status, rep.verdict);
  if (rep.status === "CHALLENGED") {
    await send(sponsor, "adjudicate_challenge 5", {
      address, functionName: "adjudicate_challenge", args: [5],
    });
  }
  const r = await read("get_report", [5]);
  console.log("challenge 5:", r.status, r.challenge_verdict, "-", r.challenge_reason);
  if (r.challenge_verdict !== "OVERTURN") throw new Error("expected OVERTURN");
}
await expire(5);

// --- NOT_REPLICATED -> expiry refund ---------------------------------------------
const bN = Number(await read("bounty_count"));
await send(sponsor, `create_bounty ${bN} Domain-for-sale claim`, {
  address, functionName: "create_bounty",
  args: ["Domain-for-sale claim",
    "The Example Domain page offers the domain for purchase and lists a price.",
    "REPLICATED only when the report page offers the domain for purchase " +
    "with a price. PARTIAL when a purchase offer appears without a price. " +
    "NOT_REPLICATED when the page states a non-commercial purpose such as " +
    "illustrative examples. INCONCLUSIVE when the page cannot be fetched.",
    "https://example.com/", BOND, 60, 60],
  value: GEN,
});
const rN = Number(await read("report_count"));
await send(researcher, `submit_report ${rN}`, {
  address, functionName: "submit_report",
  args: [bN, "https://example.org/", "Checked the page for a purchase offer and price."],
});
await send(sponsor, `judge_report ${rN}`, {
  address, functionName: "judge_report", args: [rN],
});
{
  const r = await read("get_report", [rN]);
  console.log(`report ${rN}:`, r.status, r.verdict, "-", r.verdict_reason);
  if (r.verdict !== "NOT_REPLICATED") throw new Error("expected NOT_REPLICATED");
}
await expire(bN);

// --- cancel before reports ---------------------------------------------------------
const bC = Number(await read("bounty_count"));
await send(sponsor, `create_bounty ${bC} Cancelled bounty`, {
  address, functionName: "create_bounty",
  args: ["Cancelled bounty", CLAIM, CRITERIA, "https://example.com/", BOND, 7 * 86400, 60],
  value: GEN,
});
await send(sponsor, `cancel_bounty ${bC}`, {
  address, functionName: "cancel_bounty", args: [bC],
});

const finalBalance = BigInt(await read("contract_balance"));
console.log("final contract balance:", fmt(finalBalance));
if (finalBalance !== 0n) throw new Error("contract balance not zero");

const nb = Number(await read("bounty_count"));
const nr = Number(await read("report_count"));
mkdirSync(new URL("../deploy", import.meta.url), { recursive: true });
const summary = {
  contract: address,
  deploy_tx: deployHash,
  explorer: `https://explorer-studio.genlayer.com/address/${address}`,
  bounties: await Promise.all(Array.from({ length: nb }, async (_, i) => {
    const b = await read("get_bounty", [i]);
    return { id: i, title: b.title, status: b.status, payout: String(b.payout) };
  })),
  reports: await Promise.all(Array.from({ length: nr }, async (_, i) => {
    const rep = await read("get_report", [i]);
    return { id: i, status: rep.status, verdict: rep.verdict,
             challenge_verdict: rep.challenge_verdict };
  })),
  contract_balance: String(finalBalance),
};
writeFileSync(new URL("../deploy/production.json", import.meta.url),
  JSON.stringify(summary, null, 2));
console.log("demo complete — deploy/production.json written");
