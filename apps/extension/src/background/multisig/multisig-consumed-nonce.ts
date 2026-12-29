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
  type ArgentMultisigStaleOutcome,
  staleArgentMultisigIntent,
} from "@bramble/multisig/repository";
import { sameFelt } from "@bramble/wallet-model/networks";
import { NOT_FOUND_FAILURE_THRESHOLD } from "../transactions/tx-observation";
import { type MultisigOpsDeps, multisigRpc } from "./multisig-deps";
import {
  journalObservedSubmission,
  type ObservedSubmission,
  observeSignedHash,
} from "./multisig-operation-recovery";

type FoundObservation = Extract<ObservedSubmission, { readonly kind: "found" }>;

// Open intents, and stale ones still short of the threshold with no settled
// outcome. A later sighting can still record those. A revert or rejection
// already carries an outcome, so it is not read again, except a rejection
// recorded while the nonce was unused: the nonce has moved since, so a
// co-signer's own version is possible and that claim must become `rejected`.
const awaitsConsumedNonce = (intent: ArgentMultisigSigningIntent): boolean =>
  intent.state === "collecting" ||
  intent.state === "ready" ||
  (intent.state === "stale" &&
    (intent.staleOutcome === undefined || intent.staleOutcome === "rejected-nonce-unused") &&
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

// One not-found is ordinary noise. The tally stays on the open intent; the
// miss that reaches the activity threshold is what marks it stale.
const noteMiss = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
): Promise<void> => {
  if (intent.state !== "collecting" && intent.state !== "ready") return;
  const next = (intent.notFoundCount ?? 0) + 1;
  if (next >= NOT_FOUND_FAILURE_THRESHOLD) {
    await markNonceConsumed(deps, intent);
    return;
  }
  await deps.multisigStore
    .upsertIntent({ ...intent, notFoundCount: next })
    .catch(() => "invalid" as const);
};

const priorStatus = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
): Promise<"accepted" | "reverted" | "other" | "unread"> => {
  try {
    const status = (await deps.activity.list()).find(
      (entry) =>
        entry.accountId === intent.accountId &&
        sameFelt(entry.hash, intent.prepared.transactionHash),
    )?.status;
    return status === "accepted" || status === "reverted" ? status : "other";
  } catch {
    return "unread";
  }
};

const recordExecutedIntent = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
  observed?: FoundObservation,
): Promise<void> => {
  const { staleOutcome: _outcome, staleReason: _reason, ...rest } = intent;
  const submitted: ArgentMultisigSigningIntent = {
    ...rest,
    broadcastTransactionHash: intent.prepared.transactionHash,
    state: "submitted",
  };
  // Journal only from a fresh sighting, and only when the multisig has no row yet.
  // An accepted history line is what later promotes this intent.
  if (observed) await journalObservedSubmission(deps, intent, observed);
  await deps.multisigStore.upsertIntent(submitted).catch(() => "invalid" as const);
};

const markOutcome = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
  outcome: Extract<ArgentMultisigStaleOutcome, "rejected" | "reverted">,
): Promise<void> => {
  const reason = intent.staleReason === "config" ? "config" : "nonce";
  await deps.multisigStore
    .upsertIntent({
      ...staleArgentMultisigIntent(intent, reason),
      staleOutcome: outcome,
    })
    .catch(() => "invalid" as const);
};

const settleAbsent = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
): Promise<void> => {
  const prior = await priorStatus(deps, intent);
  if (prior === "unread") return;
  if (prior === "accepted") {
    await recordExecutedIntent(deps, intent);
    return;
  }
  if (prior === "reverted") {
    await markOutcome(deps, intent, "reverted");
    return;
  }
  await noteMiss(deps, intent);
};

const settleFound = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
  observed: FoundObservation,
): Promise<void> => {
  // An unclassified answer is not a sighting and is not a miss.
  if (!observed.seen) return;
  if (observed.fate === "accepted" || observed.fate === "pending") {
    await recordExecutedIntent(deps, intent, observed);
    return;
  }
  if (observed.fate !== "rejected" && observed.fate !== "reverted") {
    const unreachable: never = observed.fate;
    return unreachable;
  }
  if (intent.signatures.length === intent.configSnapshot.threshold) {
    await markNonceConsumed(deps, intent);
    return;
  }
  if (observed.fate === "reverted") await journalObservedSubmission(deps, intent, observed);
  await markOutcome(deps, intent, observed.fate);
};

const settleConsumedNonceIntent = async (
  deps: MultisigOpsDeps,
  intent: ArgentMultisigSigningIntent,
): Promise<void> => {
  const observed = await observeSignedHash(deps, intent);
  if (observed.kind === "unknown") return;
  if (observed.kind === "absent") {
    await settleAbsent(deps, intent);
    return;
  }
  if (observed.kind !== "found") {
    const unreachable: never = observed;
    return unreachable;
  }
  await settleFound(deps, intent, observed);
};

/**
 * Resolves open intents of `record` whose prepared nonce the account has
 * moved past.
 *
 * A seen accepted or in-flight observation of the exact prepared hash records
 * the intent `submitted`. The activity line is written only when that hash is
 * not already in the multisig's log. A seen rejection or revert on a short set
 * is stored with that outcome. One not-found increments a local tally; the
 * miss that reaches the activity threshold marks the intent stale with reason
 * `nonce`. An activity row that is already accepted or reverted is the
 * sighting when the status read misses. A failed read, an unparseable nonce,
 * or an unclassified status leaves the intent unchanged. Never throws.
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
      // One intent's failure leaves it for the next refresh.
    }
  }
};
