// Integration test against live GenLayer Studionet (real consensus,
// real web fetch, real LLM verdicts). Deploys a FRESH RepliFund from
// throwaway accounts funded by the simulation faucet and exercises:
//   create bounty -> submit report -> REPLICATED -> bonded challenge ->
//   UPHOLD -> finalize, payout+bond verified by balance.
// Run: npm run test:integration
import { readFileSync } from "node:fs";
import { createAccount, createClient, isSuccessful } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

const RPC = "https://studio.genlayer.com/api";
const GEN = 10n ** 18n;
const BOND = GEN / 5n;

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
for (const a of [sponsor, researcher, challenger]) await fund(a, 20n);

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

const code = readFileSync(new URL("../../contracts/replifund.py", import.meta.url));
const deployEstimate = await sponsor.client.estimateTransactionFees();
const deployHash = await sponsor.client.deployContract({
  code, args: [],
  fees: { distribution: deployEstimate.distribution, feeValue: deployEstimate.feeValue },
});
const deployTx = await sponsor.client.waitForFinalization({ hash: deployHash, interval: 3000, retries: 160 });
if (!isSuccessful(deployTx)) throw new Error("deploy failed");
const address = deployTx.data?.contract_address ?? deployTx.to_address;
console.log("integration RepliFund:", address, "deploy tx:", deployHash);

await send(sponsor, "create_bounty", {
  address, functionName: "create_bounty",
  args: ["Illustrative-use replication",
    "The Example Domain page states the domain is for use in " +
    "illustrative examples in documents, usable without prior coordination.",
    "REPLICATED when the report page itself states the domain is for " +
    "use in illustrative examples in documents. PARTIAL when it mentions " +
    "an example domain but omits that purpose. NOT_REPLICATED when it " +
    "contradicts that purpose or is unrelated. INCONCLUSIVE when the " +
    "page cannot be fetched or contains no evidence.",
    "https://example.com/", BOND, 7 * 86400, 3600],
  value: 2n * GEN,
});
await send(researcher, "submit_report", {
  address, functionName: "submit_report",
  args: [0, "https://example.org/",
    "Independent check: the reserved example domain page states its " +
    "illustrative-examples purpose, matching the claim."],
});
await send(sponsor, "judge_report", {
  address, functionName: "judge_report", args: [0],
});
let rep = await read(address, "get_report", [0]);
console.log("report:", rep.status, rep.verdict, "-", rep.verdict_reason);
if (rep.verdict !== "REPLICATED") throw new Error("expected REPLICATED");

await send(challenger, "challenge_report", {
  address, functionName: "challenge_report",
  args: [0, "https://example.net/",
    "The report page text is identical to the original; this is a copy, " +
    "not an independent replication."],
  value: BOND,
});
await send(sponsor, "adjudicate_challenge", {
  address, functionName: "adjudicate_challenge", args: [0],
});
rep = await read(address, "get_report", [0]);
console.log("challenge:", rep.status, rep.challenge_verdict, "-", rep.challenge_reason);
if (rep.challenge_verdict !== "UPHOLD") throw new Error("expected UPHOLD");

const before = await balance(researcher);
await send(sponsor, "finalize_report", {
  address, functionName: "finalize_report", args: [0],
});
const delta = (await balance(researcher)) - before;
console.log("researcher payout+bond delta:", `${Number(delta) / 1e18} GEN`);
if (delta !== 2n * GEN + BOND) throw new Error("payout mismatch");
const finalBalance = BigInt(await read(address, "contract_balance"));
if (finalBalance !== 0n) throw new Error("contract balance not zero");
console.log("integration test PASSED");
