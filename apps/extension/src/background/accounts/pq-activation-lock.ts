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
 * In memory only: the background is one process, and the vault's pending
 * record (persisted before broadcast) carries the barrier across restarts.
 */
import { WalletError } from "@bramble/core/errors";

/** Refusal while a broadcast turn-on is not yet settled, or is starting. */
export const PQ_TURNING_ON = "Quantum protection is still turning on. Try again in a minute.";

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
  /** The account's generation; changes whenever a turn-on starts. */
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
    generation: (accountId) => generations.get(accountId) ?? 0,
    isActivating: (accountId) => holders.has(accountId),
    isExempt: (accountId, signer) => holders.get(accountId) === signer,
  };
};

/** The background's one set of locks. */
export const PQ_ACTIVATION_LOCKS = createPqActivationLocks();
