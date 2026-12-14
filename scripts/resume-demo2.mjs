// Finish the RepliFund demo on the deployed contract: finalize the
// revised report, expire the independence bounty (judge caught the
// self-submission as NOT_REPLICATED), then demo the remaining paths:
//   REPLICATED -> bonded challenge -> OVERTURN -> expiry refund
//     (evidence pages hosted in this repo under evidence/)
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
const RAW = "https://raw.githubusercontent.com/pangtat40/replifund-genlayer/main/evidence";

function actor(name) {
  const account = createAccount();
  return { name, account, client: createClient({ chain: studionet, account }) };
}
const sponsor = actor("sponsor");
const researcher = actor("researcher");
const challenger = actor("challenger");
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
for (const a of [sponsor, researcher, challenger]) await fund(a, 30n);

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
const balanceOf = (addr) => readClient.getBalance({ address: addr });
const balance = (a) => balanceOf(a.account.address);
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

async function bounty(title, claim, criteria, original, reward, duration, window) {
  const id = Number(await read("bounty_count"));
  await send(sponsor, `create_bounty ${id} ${title}`, {
    address, functionName: "create_bounty",
    args: [title, claim, criteria, original, BOND, duration, window],
    value: reward,
  });
  return id;
}
async function report(bid, url, summary) {
  const id = Number(await read("report_count"));
  await send(researcher, `submit_report ${id}`, {
    address, functionName: "submit_report", args: [bid, url, summary],
  });
  return id;
}
async function judge(rid, expect) {
  await send(sponsor, `judge_report ${rid}`, {
    address, functionName: "judge_report", args: [rid],
  });
  const r = await read("get_report", [rid]);
  console.log(`report ${rid}:`, r.status, r.verdict, "-", r.verdict_reason);
  if (r.verdict !== expect)
    throw new Error(`report ${rid} verdict ${r.verdict}, expected ${expect}`);
  return r;
}
async function expire(bid) {
  const state = await read("get_bounty", [bid]);
  if (state.status !== "OPEN") { console.log(`bounty ${bid} already ${state.status}`); return; }
  const waitMs = Number(state.deadline) * 1000 - Date.now() + 5000;
  if (waitMs > 0) { console.log(`waiting ${Math.ceil(waitMs / 1000)}s for bounty ${bid} deadline…`); await sleep(waitMs); }
  await send(sponsor, `expire_bounty ${bid}`, {
    address, functionName: "expire_bounty", args: [bid],
  });
}

// --- finalize revised report 3 (INCONCLUSIVE -> REPLICATED) -------------------
{
  const rep = await read("get_report", [3]);
  if (rep.status === "ACCEPTED") {
    const wait = Number(rep.challenge_deadline) * 1000 - Date.now() + 5000;
    if (wait > 0) await sleep(wait);
    const before = await balanceOf(rep.researcher);
    await send(sponsor, "finalize_report 3", {
      address, functionName: "finalize_report", args: [3],
    });
    await sleep(10000);
    const delta = (await balanceOf(rep.researcher)) - before;
    console.log("report 3 payout delta:", fmt(delta));
    if (delta !== GEN) throw new Error("report 3 payout mismatch");
  } else console.log("report 3 already", rep.status);
}

// --- expire bounty 4 (independence self-submission rejected) ------------------
await expire(4);

// --- REPLICATED -> challenge -> OVERTURN -> expiry refund ----------------------
const bO = await bounty("Treatment X yield replication",
  "Treatment X raises crop yield by 20 percent versus an untreated control.",
  "REPLICATED when the report shows a yield gain of 15-25 percent versus " +
  "an untreated control group with sample size at least n = 30, using " +
  "the published protocol. PARTIAL when the gain is positive but below " +
  "15 percent with a proper control and sample size. NOT_REPLICATED " +
  "when there is no control group, the sample size is below n = 30, or " +
  "there is no gain. INCONCLUSIVE when the report page cannot be fetched.",
  "https://example.com/", 1n * GEN, 180, 3600);
const rO = await report(bO, `${RAW}/report-overturn.md`,
  "Independent rerun: n = 40 plots with untreated control, 21 percent " +
  "yield gain versus control.");
await judge(rO, "REPLICATED");
const before = await balance(challenger);
await send(challenger, `challenge_report ${rO}`, {
  address, functionName: "challenge_report",
  args: [rO, `${RAW}/counter-overturn.md`,
    "Audit of the report data table: only n = 2 plots and no control " +
    "group, below the criteria minimums."],
  value: BOND,
});
await send(sponsor, `adjudicate_challenge ${rO}`, {
  address, functionName: "adjudicate_challenge", args: [rO],
});
const r = await read("get_report", [rO]);
console.log("challenge:", r.status, r.challenge_verdict, "-", r.challenge_reason);
if (r.challenge_verdict !== "OVERTURN") throw new Error("expected OVERTURN");
console.log("challenger net delta (bond back minus fees):",
  fmt((await balance(challenger)) - before));
await expire(bO);

// --- NOT_REPLICATED -> expiry refund ---------------------------------------------
const bN = await bounty("Domain-for-sale claim",
  "The Example Domain page offers the domain for purchase and lists a price.",
  "REPLICATED only when the report page offers the domain for purchase " +
  "with a price. PARTIAL when a purchase offer appears without a price. " +
  "NOT_REPLICATED when the page states a non-commercial purpose such as " +
  "illustrative examples. INCONCLUSIVE when the page cannot be fetched.",
  "https://example.com/", 1n * GEN, 60, 60);
const rN = await report(bN, "https://example.org/",
  "Checked the page for a purchase offer and price.");
await judge(rN, "NOT_REPLICATED");
await expire(bN);

// --- cancel before reports ---------------------------------------------------------
const bC = await bounty("Cancelled bounty", CLAIM, CRITERIA,
  "https://example.com/", 1n * GEN, 7 * 86400, 60);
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
