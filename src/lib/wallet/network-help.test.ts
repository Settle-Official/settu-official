import test from "node:test";
import assert from "node:assert/strict";
import { isProposalExpired, PROPOSAL_EXPIRED_HELP } from "./network-help";

// Both wordings were seen in one real session on mobile data: the proposal
// lapsed while the tab was backgrounded, and the approval then arrived for a
// proposal the page no longer held.

test("recognises WalletConnect's own expiry wording", () => {
  assert.equal(isProposalExpired(new Error("Proposal expired")), true);
  assert.equal(isProposalExpired("proposal expired"), true);
});

test("recognises the approval arriving for a proposal that is gone", () => {
  assert.equal(
    isProposalExpired(new Error("No matching key. proposal: 1796571259500299")),
    true,
  );
});

test("a session topic going missing is a different failure", () => {
  // "No matching key" also covers a dead session, which needs reconnecting
  // rather than retrying — it must not be reported as an expired request.
  assert.equal(
    isProposalExpired(new Error("No matching key. session topic doesn't exist")),
    false,
  );
});

test("unrelated failures are left alone", () => {
  for (const message of [
    "Couldn't reach the wallet connection network.",
    "Connection cancelled.",
    "failed to publish custom payload",
    "",
  ]) {
    assert.equal(isProposalExpired(new Error(message)), false, message);
  }
});

test("handles a non-Error without throwing", () => {
  assert.equal(isProposalExpired(undefined), false);
  assert.equal(isProposalExpired(null), false);
  assert.equal(isProposalExpired({}), false);
});

test("the help text tells the user the one thing that works", () => {
  assert.match(PROPOSAL_EXPIRED_HELP, /again/i);
});
