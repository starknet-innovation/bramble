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
  ["quantum protection failed", UNKNOWN],
  ["quantum protection status unknown", UNKNOWN],
];
