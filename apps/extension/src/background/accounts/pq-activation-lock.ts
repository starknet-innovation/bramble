/**
 * Turning on quantum protection versus ordinary signing, per account (issue
 * 1140).
 *
 * A turn-on takes the account's lock for as long as it runs and bumps the
 * account's generation as it starts. Ordinary (Stark) signing for the account
 * captures the generation when its policy is decided and checks it again at
 * the signing boundary, so an operation that was already in flight when a
 * turn-on began aborts instead of signing Stark-only. The turn-on's own
 * signer is exempt: it is registered here while the lock is held.
 *
 * Recording a signer (a settled turn-on, or a reconcile that finds the
 * account protected) also advances the generation, so an ordinary signing
 * operation already in flight aborts rather than complete Stark-only for an account the
 * wallet now knows is protected.
 *
 * In memory only: the background is one process, and the vault's pending
 * record (persisted before broadcast) carries the barrier across restarts.
 */
import { WalletError } from "@bramble/core/errors";

/** Refusal while a broadcast turn-on is not yet settled, or is starting. */
export const PQ_TURNING_ON = "Quantum protection is still turning on. Try again in a minute.";

/** Refusal when the account turned out protected while signing was in flight. */
export const PQ_REVIEW_AGAIN = "This account now has quantum protection. Review it again.";

/**
 * A signing-policy refusal (issue 1140): nothing was signed, and the message
 * is reader copy. Typed so a fee review shows it instead of "fee unavailable".
 */
export class PqSigningRefusal extends WalletError {}

/** The per-account turn-on locks; see the module comment. */
export type PqActivationLocks = {
  /**
   * Takes the account's lock and bumps its generation. Throws
   * {@link PQ_TURNING_ON} while another turn-on holds it. `signer` is the
   * turn-on's own signer, the only one allowed to sign while the lock is held.
   * Returns the release, which is idempotent.
   */
  readonly begin: (accountId: string, signer: object) => () => void;
  /**
   * Advances the account's generation without taking the lock: called once a
   * signer is recorded, so ordinary signing already in flight aborts.
   */
  readonly advance: (accountId: string) => void;
  /** The account's generation; changes whenever a turn-on starts or a signer is recorded. */
  readonly generation: (accountId: string) => number;
  /** Whether a turn-on holds the account's lock. */
  readonly isActivating: (accountId: string) => boolean;
  /** Whether `signer` is the signer of the turn-on holding the lock. */
  readonly isExempt: (accountId: string, signer: object) => boolean;
};

/** Fresh, empty locks. Production shares {@link PQ_ACTIVATION_LOCKS}. */
export const createPqActivationLocks = (): PqActivationLocks => {
  const generations = new Map<string, number>();
  const holders = new Map<string, object>();
  return {
    begin(accountId, signer) {
      if (holders.has(accountId)) throw new PqSigningRefusal(PQ_TURNING_ON);
      holders.set(accountId, signer);
      generations.set(accountId, (generations.get(accountId) ?? 0) + 1);
      return () => {
        if (holders.get(accountId) === signer) holders.delete(accountId);
      };
    },
    advance(accountId) {
      generations.set(accountId, (generations.get(accountId) ?? 0) + 1);
    },
    generation: (accountId) => generations.get(accountId) ?? 0,
    isActivating: (accountId) => holders.has(accountId),
    isExempt: (accountId, signer) => holders.get(accountId) === signer,
  };
};

/**
 * Throws the refusal for an ordinary signer of `accountId` captured at
 * `generation`, if it may no longer sign: a turn-on holds the account's lock
 * ({@link PQ_TURNING_ON}), or the generation moved because a turn-on started
 * or a signer was recorded ({@link PQ_REVIEW_AGAIN}). `signer`, when it is the
 * turn-on's own registered signer, is exempt.
 */
export const assertOrdinarySigner = (
  locks: PqActivationLocks,
  accountId: string,
  generation: number,
  signer?: object,
): void => {
  if (signer !== undefined && locks.isExempt(accountId, signer)) return;
  if (locks.isActivating(accountId)) throw new PqSigningRefusal(PQ_TURNING_ON);
  if (locks.generation(accountId) !== generation) throw new PqSigningRefusal(PQ_REVIEW_AGAIN);
};

/** The background's one set of locks. */
export const PQ_ACTIVATION_LOCKS = createPqActivationLocks();
