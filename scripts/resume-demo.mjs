// Resume the RepliFund demo on the already-deployed contract after the
// first run's INCONCLUSIVE step misfired (example.com serves its page
// for unknown paths, so the "404" report judged REPLICATED instead).
// Original demo accounts were throwaway; finalize/expire are
// permissionless and payouts go to the recorded researcher address, so
// fresh actors can complete the remaining paths on the same contract:
//   finalize PARTIAL (report 1) + REPLICATED (report 2)
//   INCONCLUSIVE -> revise -> REPLICATED -> payout
//   REPLICATED -> challenge -> OVERTURN -> expiry refund
//   NOT_REPLICATED -> expiry refund; cancel before reports
// Final contract balance must be 0. Writes deploy/production.json.
import { writeFileSync, mkdirSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const BOND = GEN / 5n;
const address = "0xFAE32DE91B9e183FEb9bC392e7042516F90B5b13";
const deployHash = "0x80c0ff4688ac5eb2853c4a43210d8eb5c378f8d1cc90ac4cd0011f7ab54166bd";
const origResearcher = "0x87461896f91567268795D7D3cEE1278d79BB4E2A";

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
async function finalize(rid, payee, expect) {
  const rep = await read("get_report", [rid]);
  const wait = Number(rep.challenge_deadline) * 1000 - Date.now() + 5000;
  if (rep.status === "ACCEPTED" && wait > 0) {
    console.log(`waiting ${Math.ceil(wait / 1000)}s for report ${rid} window…`);
    await sleep(wait);
  }
  const before = await balanceOf(payee);
  await send(sponsor, `finalize_report ${rid}`, {
    address, functionName: "finalize_report", args: [rid],
  });
  const delta = (await balanceOf(payee)) - before;
  console.log(`report ${rid} payout delta:`, fmt(delta));
  if (delta !== expect) {
    await sleep(10000);  // balance reads can lag finalization
    const retry = (await balanceOf(payee)) - before;
    console.log(`report ${rid} payout delta (retry):`, fmt(retry));
    if (retry !== expect) throw new Error(`report ${rid} payout mismatch`);
  }
}

// --- finalize the two accepted reports from run 1 (idempotent) ----------------
for (const rid of [1, 2]) {
  const rep = await read("get_report", [rid]);
  if (rep.status === "PAID") {
    const b = await read("get_bounty", [Number(rep.bounty_id)]);
    console.log(`report ${rid} already PAID, bounty payout ${fmt(b.payout)}`);
  } else {
    await finalize(rid, origResearcher, GEN);
  }
}

// --- INCONCLUSIVE -> revise -> REPLICATED -------------------------------------
const bI = await bounty("Illustrative-use replication (retry)", CLAIM, CRITERIA,
  "https://example.com/", 1n * GEN, 7 * 86400, 60);
const rI = await report(bI, "https://replifund-no-such-host.invalid/report",
  "Report link as submitted; full text to follow.");
await judge(rI, "INCONCLUSIVE");
await send(researcher, `revise_report ${rI}`, {
  address, functionName: "revise_report",
  args: [rI, "https://example.net/",
    "Revised: the reserved example domain page states its " +
    "illustrative-examples purpose, matching the claim."],
});
await judge(rI, "REPLICATED");

// --- REPLICATED -> challenge -> OVERTURN -> expiry refund ---------------------
const bO = await bounty("Independent replication required", CLAIM,
  CRITERIA + " The replication must be independent: submitting the " +
  "original page itself as the report is NOT_REPLICATED, and an " +
  "acceptance based on the original page must be overturned.",
  "https://example.com/", 1n * GEN, 120, 3600);
const rO = await report(bO, "https://example.com/",
  "The page states its illustrative-examples purpose, matching the claim.");
await judge(rO, "REPLICATED");
let before = await balance(challenger);
await send(challenger, `challenge_report ${rO}`, {
  address, functionName: "challenge_report",
  args: [rO, "https://example.com/",
    "The submitted report URL is the original page itself, not an " +
    "independent replication; the criteria require independence."],
  value: BOND,
});
await send(sponsor, `adjudicate_challenge ${rO}`, {
  address, functionName: "adjudicate_challenge", args: [rO],
});
let r = await read("get_report", [rO]);
console.log("challenge:", r.status, r.challenge_verdict, "-", r.challenge_reason);
if (r.challenge_verdict !== "OVERTURN") throw new Error("expected OVERTURN");
console.log("challenger net delta (bond back minus fees):",
  fmt((await balance(challenger)) - before));
let state = await read("get_bounty", [bO]);
let waitMs = Number(state.deadline) * 1000 - Date.now() + 5000;
if (waitMs > 0) { console.log(`waiting ${Math.ceil(waitMs / 1000)}s for bounty deadline…`); await sleep(waitMs); }
await send(sponsor, `expire_bounty ${bO}`, {
  address, functionName: "expire_bounty", args: [bO],
});

// --- NOT_REPLICATED -> expiry refund -------------------------------------------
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
state = await read("get_bounty", [bN]);
waitMs = Number(state.deadline) * 1000 - Date.now() + 5000;
if (waitMs > 0) { console.log(`waiting ${Math.ceil(waitMs / 1000)}s for bounty deadline…`); await sleep(waitMs); }
await send(sponsor, `expire_bounty ${bN}`, {
  address, functionName: "expire_bounty", args: [bN],
});

// --- cancel before reports -------------------------------------------------------
const bC = await bounty("Cancelled bounty", CLAIM, CRITERIA,
  "https://example.com/", 1n * GEN, 7 * 86400, 60);
await send(sponsor, `cancel_bounty ${bC}`, {
  address, functionName: "cancel_bounty", args: [bC],
});

// --- finalize the revised report after its window --------------------------------
await finalize(rI, researcher.account.address, GEN);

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
console.log("resume demo DONE — deploy/production.json written");
