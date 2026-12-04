/**
 * Reader-facing sentences for Quantum protection (issue 1140), consumed by the
 * main table in ./friendly-error-copy. Split from it by the size budget; same
 * contract — exact lowercase diagnostic to sentence. A turn-on whose reply was
 * lost or malformed may have been submitted, so it reads as unknown.
 */
import { SUBMISSION_UNKNOWN } from "./friendly-error-shared";

const UNKNOWN = SUBMISSION_UNKNOWN("Turning on quantum protection");

/** Quantum protection entries merged into ERROR_COPY, in table order. */
export const QUANTUM_ERROR_COPY: readonly (readonly [string, string])[] = [
  ["review quantum protection again.", "Review quantum protection again."],
  [
    "quantum protection isn't available for this account",
    "Quantum protection isn't available for this account.",
  ],
  [
    "couldn't read this account's protection. try again.",
    "Couldn't read this account's protection. Try again.",
  ],
  ["quantum protection unavailable", "Couldn't load quantum protection. Try again."],
  // Recovery of created protected accounts: a pick the chain no longer
  // matches, and a network or Krusty without post-quantum accounts.
  [
    "this quantum-protected account changed. search again.",
    "This quantum-protected account changed. Search again.",
  ],
  [
    "quantum-protected accounts can't be restored here",
    "Quantum-protected accounts can't be restored here.",
  ],
  // An upgraded account protected by a key the phrase doesn't hold, at
  // restore and at signing; a turn-on the chain has not settled yet; and a
  // chain that could not be read to settle it. Nothing was signed in any.
  [
    "this account is protected by a key this phrase doesn't hold, so it can't be restored here.",
    "This account is protected by a key this phrase doesn't hold, so it can't be restored here.",
  ],
  [
    "this account is protected by a key this wallet doesn't hold.",
    "This account is protected by a key this wallet doesn't hold.",
  ],
  [
    "quantum protection is still turning on. try again in a minute.",
    "Quantum protection is still turning on. Try again in a minute.",
  ],
  [
    "couldn't confirm this account's quantum protection. try again.",
    "Couldn't confirm this account's quantum protection. Try again.",
  ],
  // The signing policy: a turn-on still unsettled after a long while, a lane
  // that cannot sign post-quantum, and an account that turned out protected
  // on chain (its signer is recorded now, so a fresh review signs with it).
  [
    "quantum protection isn't confirmed yet. try again later.",
    "Quantum protection isn't confirmed yet. Try again later.",
  ],
  [
    "this action isn't available with quantum protection.",
    "This action isn't available with quantum protection.",
  ],
  [
    "this account now has quantum protection. review it again.",
    "This account now has quantum protection. Review it again.",
  ],
  [
    "couldn't turn on quantum protection. nothing was sent.",
    "Couldn't turn on quantum protection. Nothing was sent.",
  ],
  ["quantum protection failed", UNKNOWN],
  ["quantum protection status unknown", UNKNOWN],
];
