# RepliFund — research replication bounties settled by validator jury

An Intelligent Contract for GenLayer Studionet. A sponsor escrows a GEN
reward for independently replicating a stated research claim, writing the
claim, a link to the original work, and plain-language replication
criteria (protocol, tolerance, what counts as reproduced) up front, before
anyone submits. Researchers submit a public replication report URL.
GenLayer validators fetch the original page and the report page, and an
LLM judges the report against the sponsor's criteria under consensus.

## Why this needs GenLayer

Whether a replication succeeded is a judgment over unstructured evidence:
effect sizes, tolerances, protocol deviations, missing appendices. A
deterministic contract cannot read a report and decide; a single trusted
reviewer reintroduces exactly the gatekeeping replication bounties exist
to remove. RepliFund puts the verdict in Optimistic Democracy: a leader
proposes, independent validators re-fetch and re-judge, and money moves
only on the agreed verdict.

Crowding note: bug bounties, parametric/flight insurance, music/IP
licensing, and translation-quality escrows already have multiple
Studionet incumbents. Research-replication bounties did not appear in
search results; RepliFund is differentiated by tolerance-based verdicts
(REPLICATED / PARTIAL / NOT_REPLICATED / INCONCLUSIVE), a one-shot
revision for inconclusive evidence, and a bonded counter-evidence
challenge before payout.

## Verdicts and settlement

| Verdict | Meaning | Settlement |
|---|---|---|
| `REPLICATED` | Claim reproduced within criteria tolerance | Full reward after challenge window |
| `PARTIAL` | Effect partly reproduced / outside tolerance | Half reward, half refunded to sponsor |
| `NOT_REPLICATED` | Evidence contradicts or fails the claim | No payout; bounty stays open |
| `INCONCLUSIVE` | Evidence unreachable or ambiguous | Researcher may revise once |

An accepted report locks the bounty and opens a bonded challenge window.
Anyone except the researcher may post the bond with counter-evidence;
validators re-judge: `UPHOLD` sends the bond to the researcher at payout,
`OVERTURN` returns the bond, rejects the report, and reopens the bounty.
If the deadline passes with no accepted report, the sponsor reclaims the
full reward (in-time reports must be judged first, so a valid replication
cannot be expired away unjudged). The sponsor may cancel before the first
report. There is no admin, owner withdrawal, or pause path.

## Equivalence strategy

Custom leader/validator. The leader fetches both pages and its LLM
returns `{verdict, reason}`; each validator re-fetches and re-runs the
same prompt, accepting only if its own verdict matches exactly. The
reason is display-only and never compared. Sponsor, researcher,
challenger, and fetched page text are fenced as untrusted data in every
prompt, with explicit instruction-ignoring rules.

## Deployed demo (Studionet)

- Contract: `0xFAE32DE91B9e183FEb9bC392e7042516F90B5b13`
- Explorer: https://explorer-studio.genlayer.com/address/0xFAE32DE91B9e183FEb9bC392e7042516F90B5b13
- 8 bounties, 7 reports, every verdict path exercised, final contract
  balance 0 GEN. Evidence pages for the overturn path live in `evidence/`;
  other paths use the stable example.com/.org/.net reserved-domain pages
  with criteria written against their known text. The demo needed two
  resume scripts (`scripts/resume-demo*.mjs`) after an example.com
  unknown-path quirk and a transient Studionet RPC HTML error; both are
  kept in the repo and documented in their headers.

## Layout

- `contracts/replifund.py` — the Intelligent Contract (pinned GenVM runner)
- `scripts/demo.mjs` — deploy + full live demo of every verdict path
- `tests/direct/test_replifund.py` — direct tests, mocked web/LLM
- `tests/integration/test_studionet.mjs` — live Studionet integration test
- `deploy/production.json` — demo deployment record (written by the demo)

## Run

```bash
npm install
npm run demo              # deploy + demo all paths on Studionet
npm run test:integration  # fresh deploy, replicated -> challenge -> payout
genvm-lint check contracts/replifund.py --json
pytest tests/direct/ -v
```

Studionet only; demo accounts are throwaway and funded by the simulation
faucet. No real funds.

## Testing status

- `genvm-lint check contracts/replifund.py --json` — PASS (14 methods).
- Direct tests are written with mocked web/LLM, but the genlayer-test
  direct loader currently fails in this environment with
  `ImportError: Failed to load contract: unexpected end of memory`
  (same failure seen on prior projects here); recorded honestly rather
  than faked. Consensus behavior is covered by the live demo and the
  Studionet integration test.
- Live demo + integration evidence: see `deploy/production.json` and the
  contract explorer page linked from the submission.
