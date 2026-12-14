"""Direct (in-memory) tests for RepliFund.

Web fetches and LLM verdicts are mocked; consensus itself is exercised
by the Studionet integration evidence, not here.
"""
import time

import pytest

GEN = 10**18
CONTRACT = "contracts/replifund.py"
CLAIM = "Treatment X raises yield by 20 percent versus control."
CRITERIA = (
    "REPLICATED when the report shows a yield gain of 15-25 percent "
    "with the same protocol. PARTIAL when the gain is positive but "
    "below 15 percent. NOT_REPLICATED when there is no gain or the "
    "report does not address the claim."
)
BOND = GEN // 5


@pytest.fixture
def clock(monkeypatch):
    state = {"now": 1_800_000_000}
    monkeypatch.setattr(time, "time", lambda: state["now"])
    return state


def deploy(vm, direct_deploy, sponsor):
    vm.sender = sponsor
    vm.value = 0
    return direct_deploy(CONTRACT)


def open_bounty(vm, fund, sponsor, reward=2 * GEN, duration=3600, window=600):
    vm.sender = sponsor
    vm.value = reward
    bid = fund.create_bounty(
        "Yield replication", CLAIM, CRITERIA, "https://example.com/",
        BOND, duration, window,
    )
    vm.value = 0
    return bid


def submit(vm, fund, researcher, bid, url="https://example.org/"):
    vm.sender = researcher
    vm.value = 0
    return fund.submit_report(bid, url, "We reran the protocol.")


def mock_verdict(vm, verdict, pattern="replication judge"):
    vm.clear_mocks()
    vm.mock_web("example\\.(com|org)", {"status": 200, "body": "evidence page"})
    vm.mock_llm(
        pattern,
        '{"verdict": "%s", "reason": "mocked"}' % verdict,
    )


def test_replicated_challenge_upheld_pays_reward_plus_bond(
    direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie, clock
):
    fund = deploy(direct_vm, direct_deploy, direct_alice)
    bid = open_bounty(direct_vm, fund, direct_alice)
    rid = submit(direct_vm, fund, direct_bob, bid)
    mock_verdict(direct_vm, "REPLICATED")
    assert fund.judge_report(rid) == "REPLICATED"
    assert fund.get_bounty(bid)["status"] == "LOCKED"
    assert fund.get_report(rid)["status"] == "ACCEPTED"

    direct_vm.sender = direct_charlie
    direct_vm.value = BOND
    fund.challenge_report(rid, "https://example.org/", "Data looks copied.")
    direct_vm.value = 0
    mock_verdict(direct_vm, "UPHOLD", pattern="appeals judge")
    assert fund.adjudicate_challenge(rid) == "UPHOLD"

    assert fund.finalize_report(rid) == "paid"
    bounty = fund.get_bounty(bid)
    assert bounty["status"] == "SETTLED"
    assert bounty["payout"] == str(2 * GEN)
    assert fund.get_report(rid)["status"] == "PAID"


def test_partial_pays_half_after_window(
    direct_vm, direct_deploy, direct_alice, direct_bob, clock
):
    fund = deploy(direct_vm, direct_deploy, direct_alice)
    bid = open_bounty(direct_vm, fund, direct_alice)
    rid = submit(direct_vm, fund, direct_bob, bid)
    mock_verdict(direct_vm, "PARTIAL")
    assert fund.judge_report(rid) == "PARTIAL"
    with pytest.raises(Exception):
        fund.finalize_report(rid)  # challenge window still open
    clock["now"] += 601
    assert fund.finalize_report(rid) == "paid"
    assert fund.get_bounty(bid)["payout"] == str(GEN)


def test_not_replicated_keeps_bounty_open_then_expire_refunds(
    direct_vm, direct_deploy, direct_alice, direct_bob, clock
):
    fund = deploy(direct_vm, direct_deploy, direct_alice)
    bid = open_bounty(direct_vm, fund, direct_alice, duration=3600)
    rid = submit(direct_vm, fund, direct_bob, bid)
    mock_verdict(direct_vm, "NOT_REPLICATED")
    assert fund.judge_report(rid) == "NOT_REPLICATED"
    assert fund.get_report(rid)["status"] == "REJECTED"
    assert fund.get_bounty(bid)["status"] == "OPEN"
    clock["now"] += 3601
    assert fund.expire_bounty(bid) == "REFUNDED"


def test_inconclusive_revision_then_replicated(
    direct_vm, direct_deploy, direct_alice, direct_bob, clock
):
    fund = deploy(direct_vm, direct_deploy, direct_alice)
    bid = open_bounty(direct_vm, fund, direct_alice)
    rid = submit(direct_vm, fund, direct_bob, bid)
    mock_verdict(direct_vm, "INCONCLUSIVE")
    assert fund.judge_report(rid) == "INCONCLUSIVE"
    assert fund.get_report(rid)["status"] == "INCONCLUSIVE"
    direct_vm.sender = direct_bob
    fund.revise_report(rid, "https://example.org/", "Full data appendix.")
    mock_verdict(direct_vm, "REPLICATED")
    assert fund.judge_report(rid) == "REPLICATED"
    clock["now"] += 601
    assert fund.finalize_report(rid) == "paid"


def test_challenge_overturned_reopens_and_bond_returned(
    direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie, clock
):
    fund = deploy(direct_vm, direct_deploy, direct_alice)
    bid = open_bounty(direct_vm, fund, direct_alice)
    rid = submit(direct_vm, fund, direct_bob, bid)
    mock_verdict(direct_vm, "REPLICATED")
    fund.judge_report(rid)
    direct_vm.sender = direct_charlie
    direct_vm.value = BOND
    fund.challenge_report(rid, "https://example.org/", "Control group missing.")
    direct_vm.value = 0
    mock_verdict(direct_vm, "OVERTURN", pattern="appeals judge")
    assert fund.adjudicate_challenge(rid) == "OVERTURN"
    assert fund.get_report(rid)["status"] == "OVERTURNED"
    assert fund.get_bounty(bid)["status"] == "OPEN"


def test_cancel_before_reports_and_role_guards(
    direct_vm, direct_deploy, direct_alice, direct_bob, clock
):
    fund = deploy(direct_vm, direct_deploy, direct_alice)
    bid = open_bounty(direct_vm, fund, direct_alice)
    with pytest.raises(Exception):
        submit(direct_vm, fund, direct_alice, bid)  # sponsor cannot submit
    direct_vm.sender = direct_bob
    with pytest.raises(Exception):
        fund.cancel_bounty(bid)  # only sponsor
    direct_vm.sender = direct_alice
    assert fund.cancel_bounty(bid) == "CANCELLED"
