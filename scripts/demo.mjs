// Deploy + full live demo for RepliFund on Studionet.
// Exercises every verdict path with balance verification:
//   bounty 0: REPLICATED -> bonded challenge -> UPHOLD -> payout+bond
//   bounty 1: PARTIAL -> window -> half payout, half refunded
//   bounty 2: NOT_REPLICATED -> expiry -> sponsor refund
//   bounty 3: INCONCLUSIVE -> revise -> REPLICATED -> payout
//   bounty 4: REPLICATED -> challenge -> OVERTURN -> bond back, refund
//   bounty 5: cancel before reports -> full refund
// Evidence pages are the stable example.com/.org/.net reserved-domain
// pages; criteria are written against their known text. Final contract
// balance must be 0. Run: npm run demo
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const BOND = GEN / 5n; // 0.2 GEN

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
const read = (address, functionName, args = []) =>
  readClient.readContract({ address, functionName, args });
const balance = (a) => readClient.getBalance({ address: a.account.address });
const fmt = (wei) => `${Number(BigInt(wei)) / 1e18} GEN`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const code = readFileSync(new URL("../contracts/replifund.py", import.meta.url));
const deployEstimate = await sponsor.client.estimateTransactionFees();
const deployHash = await sponsor.client.deployContract({
  code, args: [],
  fees: { distribution: deployEstimate.distribution, feeValue: deployEstimate.feeValue },
});
const deployTx = await sponsor.client.waitForFinalization({ hash: deployHash, interval: 3000, retries: 160 });
if (!isSuccessful(deployTx)) throw new Error("deploy failed");
const address = deployTx.data?.contract_address ?? deployTx.to_address;
console.log("RepliFund:", address, "deploy tx:", deployHash);

const CLAIM = "The Example Domain page states the domain is for use in " +
  "illustrative examples in documents, usable without prior coordination.";
const CRITERIA = "REPLICATED when the report page itself states the domain " +
  "is for use in illustrative examples in documents. PARTIAL when the " +
  "report page mentions an example domain but omits that purpose. " +
  "NOT_REPLICATED when the report page contradicts that purpose or is " +
  "unrelated. INCONCLUSIVE when the report page cannot be fetched or " +
  "contains no replication evidence at all.";

async function bounty(title, claim, criteria, original, reward, duration, window) {
  const id = Number(await read(address, "bounty_count"));
  await send(sponsor, `create_bounty ${id} ${title}`, {
    address, functionName: "create_bounty",
    args: [title, claim, criteria, original, BOND, duration, window],
    value: reward,
  });
  return id;
}
async function report(bid, url, summary) {
  const id = Number(await read(address, "report_count"));
  await send(researcher, `submit_report ${id}`, {
    address, functionName: "submit_report", args: [bid, url, summary],
  });
  return id;
}
async function judge(rid, expect) {
  await send(sponsor, `judge_report ${rid}`, {
    address, functionName: "judge_report", args: [rid],
  });
  const r = await read(address, "get_report", [rid]);
  console.log(`report ${rid}:`, r.status, r.verdict, "-", r.verdict_reason);
  if (r.verdict !== expect)
    throw new Error(`report ${rid} verdict ${r.verdict}, expected ${expect}`);
  return r;
}

// --- bounty 0: REPLICATED -> challenge -> UPHOLD -> payout + bond -----------
const b0 = await bounty("Illustrative-use replication", CLAIM, CRITERIA,
  "https://example.com/", 2n * GEN, 7 * 86400, 3600);
const r0 = await report(b0, "https://example.org/",
  "Independent check: the reserved example domain page states its " +
  "illustrative-examples purpose, matching the claim.");
await judge(r0, "REPLICATED");
await send(challenger, "challenge_report 0", {
  address, functionName: "challenge_report",
  args: [r0, "https://example.net/",
    "The report page text is identical to the original; this is a copy, " +
    "not an independent replication."],
  value: BOND,
});
await send(sponsor, "adjudicate_challenge 0", {
  address, functionName: "adjudicate_challenge", args: [r0],
});
let r = await read(address, "get_report", [r0]);
console.log("challenge 0:", r.status, r.challenge_verdict, "-", r.challenge_reason);
if (r.challenge_verdict !== "UPHOLD") throw new Error("expected UPHOLD");
let before = await balance(researcher);
await send(sponsor, "finalize_report 0", {
  address, functionName: "finalize_report", args: [r0],
});
let delta = (await balance(researcher)) - before;
console.log("researcher payout+bond delta:", fmt(delta));
if (delta !== 2n * GEN + BOND) throw new Error("bounty 0 payout mismatch");

// --- bounty 1: PARTIAL -> half payout after window ---------------------------
const b1 = await bounty("Two-part claim replication",
  "The Example Domain page states its illustrative-examples purpose AND " +
  "lists a contact email address for permission requests.",
  "REPLICATED only when the report page shows BOTH the " +
  "illustrative-examples purpose and a contact email address. PARTIAL " +
  "when exactly one of the two parts is shown. NOT_REPLICATED when " +
  "neither part is shown. INCONCLUSIVE when the page cannot be fetched.",
  "https://example.com/", 2n * GEN, 7 * 86400, 60);
const r1 = await report(b1, "https://example.org/",
  "Checked the page: it states the illustrative-examples purpose; no " +
  "contact email is listed anywhere on it.");
await judge(r1, "PARTIAL");

// --- bounty 3: INCONCLUSIVE -> revise -> REPLICATED --------------------------
const b3 = await bounty("Illustrative-use replication (retry)", CLAIM, CRITERIA,
  "https://example.com/", 1n * GEN, 7 * 86400, 60);
const r3 = await report(b3, "https://replifund-no-such-host.invalid/report",
  "Report link as submitted; full text to follow.");
await judge(r3, "INCONCLUSIVE");
await send(researcher, "revise_report 3", {
  address, functionName: "revise_report",
  args: [r3, "https://example.net/",
    "Revised: the reserved example domain page states its " +
    "illustrative-examples purpose, matching the claim."],
});
await judge(r3, "REPLICATED");

// --- bounty 4: REPLICATED -> challenge -> OVERTURN -> refund -----------------
const b4 = await bounty("Independent replication required", CLAIM,
  CRITERIA + " The replication must be independent: submitting the " +
  "original page itself as the report is NOT_REPLICATED, and an " +
  "acceptance based on the original page must be overturned.",
  "https://example.com/", 1n * GEN, 120, 3600);
const r4 = await report(b4, "https://example.com/",
  "The page states its illustrative-examples purpose, matching the claim.");
await judge(r4, "REPLICATED");
before = await balance(challenger);
await send(challenger, "challenge_report 4", {
  address, functionName: "challenge_report",
  args: [r4, "https://example.com/",
    "The submitted report URL is the original page itself, not an " +
    "independent replication; the criteria require independence."],
  value: BOND,
});
await send(sponsor, "adjudicate_challenge 4", {
  address, functionName: "adjudicate_challenge", args: [r4],
});
r = await read(address, "get_report", [r4]);
console.log("challenge 4:", r.status, r.challenge_verdict, "-", r.challenge_reason);
if (r.challenge_verdict !== "OVERTURN") throw new Error("expected OVERTURN");
delta = (await balance(challenger)) - before;
console.log("challenger net delta (bond back minus fees):", fmt(delta));
const b4state = await read(address, "get_bounty", [b4]);
const waitMs = Number(b4state.deadline) * 1000 - Date.now() + 5000;
if (waitMs > 0) { console.log(`waiting ${Math.ceil(waitMs / 1000)}s for bounty 4 deadline…`); await sleep(waitMs); }
await send(sponsor, "expire_bounty 4", {
  address, functionName: "expire_bounty", args: [b4],
});

// --- bounty 2: NOT_REPLICATED -> expiry refund -------------------------------
const b2 = await bounty("Domain-for-sale claim",
  "The Example Domain page offers the domain for purchase and lists a price.",
  "REPLICATED only when the report page offers the domain for purchase " +
  "with a price. PARTIAL when a purchase offer appears without a price. " +
  "NOT_REPLICATED when the page states a non-commercial purpose such as " +
  "illustrative examples. INCONCLUSIVE when the page cannot be fetched.",
  "https://example.com/", 1n * GEN, 60, 60);
const r2 = await report(b2, "https://example.org/",
  "Checked the page for a purchase offer and price.");
await judge(r2, "NOT_REPLICATED");
const b2state = await read(address, "get_bounty", [b2]);
const wait2 = Number(b2state.deadline) * 1000 - Date.now() + 5000;
if (wait2 > 0) { console.log(`waiting ${Math.ceil(wait2 / 1000)}s for bounty 2 deadline…`); await sleep(wait2); }
await send(sponsor, "expire_bounty 2", {
  address, functionName: "expire_bounty", args: [b2],
});

// --- bounty 5: cancel before reports ------------------------------------------
const b5 = await bounty("Cancelled bounty", CLAIM, CRITERIA,
  "https://example.com/", 1n * GEN, 7 * 86400, 60);
await send(sponsor, "cancel_bounty 5", {
  address, functionName: "cancel_bounty", args: [b5],
});

// --- finalize bounties 1 and 3 after their 60s windows ------------------------
for (const [rid, expect] of [[r1, GEN], [r3, GEN]]) {
  const rep = await read(address, "get_report", [rid]);
  const wait = Number(rep.challenge_deadline) * 1000 - Date.now() + 5000;
  if (wait > 0) { console.log(`waiting ${Math.ceil(wait / 1000)}s for report ${rid} window…`); await sleep(wait); }
  before = await balance(researcher);
  await send(sponsor, `finalize_report ${rid}`, {
    address, functionName: "finalize_report", args: [rid],
  });
  delta = (await balance(researcher)) - before;
  console.log(`report ${rid} payout delta:`, fmt(delta));
  if (delta !== expect) throw new Error(`report ${rid} payout mismatch`);
}

const finalBalance = BigInt(await read(address, "contract_balance"));
console.log("final contract balance:", fmt(finalBalance));
if (finalBalance !== 0n) throw new Error("contract balance not zero");

mkdirSync(new URL("../deploy", import.meta.url), { recursive: true });
const summary = {
  contract: address,
  deploy_tx: deployHash,
  explorer: `https://explorer-studio.genlayer.com/address/${address}`,
  bounties: await Promise.all([0, 1, 2, 3, 4, 5].map(async (i) => {
    const b = await read(address, "get_bounty", [i]);
    return { id: i, title: b.title, status: b.status, payout: String(b.payout) };
  })),
  reports: await Promise.all([0, 1, 2, 3, 4].map(async (i) => {
    const rep = await read(address, "get_report", [i]);
    return { id: i, status: rep.status, verdict: rep.verdict,
             challenge_verdict: rep.challenge_verdict };
  })),
  contract_balance: String(finalBalance),
  demo_accounts: {
    sponsor: sponsor.account.address,
    researcher: researcher.account.address,
    challenger: challenger.account.address,
  },
};
writeFileSync(new URL("../deploy/production.json", import.meta.url),
  JSON.stringify(summary, null, 2));
console.log("demo DONE — deploy/production.json written");
