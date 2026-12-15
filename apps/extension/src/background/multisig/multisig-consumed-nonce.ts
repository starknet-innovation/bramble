/**
 * Settles Argent intents whose account nonce has already moved on.
 *
 * A co-signer can finish a frozen hash and broadcast it from their own copy
 * while this wallet still holds a `collecting` or `ready` intent. The nonce
 * moving is not proof that this hash was the one: only a seen accepted or
 * in-flight observation of the exact prepared hash records it submitted.
 */
import {
  type ArgentMultisigRecord,
  type ArgentMultisigSigningIntent,
  staleArgentMultisigIntent,
} from "@bramble/multisig/repository";
import { type MultisigOpsDeps, multisigRpc } from "./multisig-deps";
import {
  journalObservedSubmission,
  type ObservedSubmission,
  observeSignedHash,
} from "./multisig-operation-recovery";

// Open intents, and stale ones still short of the threshold with no settled
// outcome. A fully signed stale intent is recovered separately, which also
// records a revert or a sequencer rejection. A short one is not, so a hash
// that shows up after an earlier miss would otherwise stay stale forever.
const awaitsConsumedNonce = (intent: ArgentMultisigSigningIntent): boolean =>
  intent.state === "collecting" ||
  intent.state === "ready" ||
  (intent.state === "stale" &&
    intent.staleOutcome === undefined &&
    intent.signatures.length < intent.configSnapshot.threshold);

const nonceMovedPast = (chainNonce: bigint, intent: ArgentMultisigSigningIntent): boolean => {
  try {
    return chainNonce > BigInt(intent.prepared.nonce);
  } catch {
    return false;
  }
};

// `config` stays: the signer set changed, which a nonce note must not erase.
// An existing `nonce` is already the answer. `fee` and `proof` yield, because
// neither is still the reason once the nonce has moved.
const markNonceConsumed = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
): Promise<void> => {
  if (
    intent.state === "stale" &&
    (intent.staleReason === "config" || intent.staleReason === "nonce")
  ) {
    return;
  }
  await deps.multisigStore
    .upsertIntent(staleArgentMultisigIntent(intent, "nonce"))
    .catch(() => "invalid" as const);
};

const recordExecutedIntent = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
  observed: Extract<ObservedSubmission, { readonly kind: "found" }>,
): Promise<void> => {
  const { staleOutcome: _outcome, staleReason: _reason, ...rest } = intent;
  const submitted: ArgentMultisigSigningIntent = {
    ...rest,
    broadcastTransactionHash: intent.prepared.transactionHash,
    state: "submitted",
  };
  // Journal first. A retry after a failed state write replaces the same hash,
  // while the other order can leave `submitted` with nothing to settle it.
  await journalObservedSubmission(deps, intent, observed);
  await deps.multisigStore.upsertIntent(submitted).catch(() => "invalid" as const);
};

const settleConsumedNonceIntent = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
): Promise<void> => {
  const observed = await observeSignedHash(deps, intent);
  if (observed.kind === "unknown") return;
  if (observed.kind === "absent") {
    await markNonceConsumed(deps, intent);
    return;
  }
  if (observed.kind !== "found") {
    const unreachable: never = observed;
    return unreachable;
  }
  // An unclassified answer is not a sighting. Leave the intent for the next
  // refresh rather than treating the nonce move as proof of this hash.
  if (!observed.seen) return;
  switch (observed.fate) {
    case "accepted":
    case "pending":
      await recordExecutedIntent(deps, intent, observed);
      return;
    case "rejected":
    case "reverted":
      await markNonceConsumed(deps, intent);
      return;
    default: {
      const unreachable: never = observed.fate;
      return unreachable;
    }
  }
};

/**
 * Resolves open intents of `record` whose prepared nonce the account has
 * moved past.
 *
 * A seen accepted or in-flight observation of the exact prepared hash records
 * the intent `submitted` and journals it, including when this wallet holds
 * fewer signatures than the threshold. A definitive miss, rejection, or
 * revert marks it stale with reason `nonce` (a recorded `config` reason is
 * left as it is). A failed read, an unparseable nonce, or an unclassified
 * status leaves the intent unchanged. One intent's failure does not stop the
 * others. Never throws.
 */
export const resolveConsumedNonceIntents = async (
  deps: MultisigOpsDeps,
  record: ArgentMultisigRecord,
  rpcUrls: readonly string[],
): Promise<void> => {
  const candidates = (await deps.multisigStore.listIntents()).filter(
    (intent) => intent.accountId === record.id && awaitsConsumedNonce(intent),
  );
  if (candidates.length === 0) return;
  const nonce = await multisigRpc(deps)
    .getNonce({ address: record.address, rpcUrls })
    .catch(() => null);
  if (nonce === null) return;
  let chainNonce: bigint;
  try {
    chainNonce = BigInt(nonce);
  } catch {
    return;
  }
  for (const intent of candidates) {
    if (!nonceMovedPast(chainNonce, intent)) continue;
    try {
      await settleConsumedNonceIntent(deps, intent);
    } catch {
      // A failed journal leaves this intent for the next refresh.
    }
  }
};
