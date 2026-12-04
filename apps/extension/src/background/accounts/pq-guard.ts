/**
 * Which signer an own account must sign with (issue 1140), settled against the
 * chain before any signature.
 *
 * - A recorded post-quantum signer with no turn-on pending is used as is, with
 *   no chain read.
 * - With nothing recorded, on a network that has the post-quantum class, the
 *   chain is read: an account protected with this phrase's key (upgraded on
 *   another device, or restored before its signer was known) has the signer
 *   recorded and used; one protected by any other key is refused. It is never
 *   signed for Stark-only.
 * - A turn-on that was broadcast but not settled blocks every signature until
 *   the chain shows it: confirmed, the signer is recorded; reverted, rejected,
 *   or never accepted within {@link PQ_PENDING_TTL_MS}, it is dropped and the
 *   account is unprotected again.
 *
 * Refusals throw a WalletError with reader copy. A chain that cannot be read
 * refuses rather than guessing. Independent of the `pq.accounts` flag, which
 * gates UI only.
 */
import { WalletError } from "@bramble/core/errors";
import type { WalletPreferencesStore } from "@bramble/settings/preferences";
import {
  type PqOnChainState,
  readPqOnChainState,
  readPqPublicKey,
} from "@bramble/starknet/post-quantum-account";
import { withRpcFallback } from "@bramble/starknet/provider";
import { systemClock } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS, sameFelt } from "@bramble/wallet-model/networks";
import { type PqSignerRef, pqAccountClassHash } from "@bramble/wallet-model/post-quantum";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { networkRpcUrls } from "../runtime/runtime-state";
import type { WalletStatusReader } from "./wallet-reader";

/** How long a broadcast turn-on may stay unaccepted before it is dropped. */
export const PQ_PENDING_TTL_MS = 30 * 60_000;

/** Refusal while a broadcast turn-on is not yet settled. */
export const PQ_TURNING_ON = "Quantum protection is still turning on. Try again in a minute.";
/** Refusal for an account protected by a key this wallet does not hold. */
export const PQ_FOREIGN_KEY = "This account is protected by a key this wallet doesn't hold.";
/** Refusal when the chain cannot be read to settle the account's protection. */
export const PQ_UNCONFIRMED = "Couldn't confirm this account's quantum protection. Try again.";

/** What the chain says about an account: its state and the key it holds. */
export type QuantumChainRead = (
  rpcUrls: readonly string[],
  address: string,
  pqClassHash: string,
) => Promise<{ readonly key: readonly string[]; readonly state: PqOnChainState }>;

/** The production chain read: class, scheme and mode, then the key if protected. */
export const readQuantumChain: QuantumChainRead = (rpcUrls, address, pqClassHash) =>
  withRpcFallback(rpcUrls, async (provider) => {
    const state = await readPqOnChainState(provider, address, pqClassHash);
    return {
      key: state.status === "protected" ? await readPqPublicKey(provider, address) : [],
      state,
    };
  });

/** Collaborators of {@link requiredPqSigner}; `chain` and `now` default to production. */
export type PqGuardDeps = {
  readonly chain?: QuantumChainRead;
  readonly now?: () => number;
  readonly preferencesStore: Pick<WalletPreferencesStore, "read">;
  /** Absent in narrow callers: anything that would need it then refuses. */
  readonly runtimeRpc?: Pick<RuntimeRpc, "getDeploymentStatus" | "getTransactionStatuses">;
  readonly wallet: Pick<
    WalletStatusReader,
    "clearPqPending" | "readPqPending" | "readPqSigners" | "recordPqSigner"
  >;
};

type GuardedAccount = Pick<
  AccountRef,
  "accountContractType" | "address" | "classHash" | "derivation" | "id" | "networkId"
>;

const canBeProtected = (account: GuardedAccount): boolean =>
  account.accountContractType === "openzeppelin" && account.derivation.kind === "starknet-bip44";

// The chain's view, with a plain account the chain shows undeployed counted
// as unprotected (it cannot have been upgraded). Anything unreadable refuses.
const readChain = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  rpcUrls: readonly string[],
  pqClass: string,
) => {
  try {
    return await (deps.chain ?? readQuantumChain)(rpcUrls, account.address, pqClass);
  } catch {
    const deployed = await deps.runtimeRpc
      ?.getDeploymentStatus({ accountAddress: account.address, rpcUrls })
      .catch(() => null);
    if (deployed === false) return { key: [], state: { status: "unprotected" } } as const;
    throw new WalletError(PQ_UNCONFIRMED);
  }
};

// A turn-on the chain does not show yet: dropped once it reverted, was
// rejected or expired; otherwise every signature waits for it.
const settleUnseenTurnOn = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
  pending: { readonly since: number; readonly transactionHash: string },
  rpcUrls: readonly string[],
): Promise<void> => {
  const statuses = await deps.runtimeRpc
    ?.getTransactionStatuses({ hashes: [pending.transactionHash], rpcUrls })
    .catch(() => null);
  const status = statuses?.[pending.transactionHash]?.status;
  const expired = (deps.now ?? systemClock)() - pending.since > PQ_PENDING_TTL_MS;
  if (status !== "rejected" && status !== "reverted" && !expired) {
    throw new WalletError(PQ_TURNING_ON);
  }
  await deps.wallet.clearPqPending?.({
    accountId: account.id,
    transactionHash: pending.transactionHash,
    vaultPassphrase,
  });
};

/**
 * The signer `account` must sign with: its post-quantum signer, or null for
 * an account that is not protected. Throws a WalletError to refuse; see the
 * module comment for when.
 */
export const requiredPqSigner = async (
  deps: PqGuardDeps,
  account: GuardedAccount,
  vaultPassphrase: string,
): Promise<PqSignerRef | null> => {
  if (!canBeProtected(account) || !deps.wallet.readPqSigners) return null;
  const recorded = (await deps.wallet.readPqSigners(vaultPassphrase))[account.id];
  const pending = (await deps.wallet.readPqPending?.(vaultPassphrase))?.[account.id];
  if (recorded && !pending) return recorded;
  const pqClass = pqAccountClassHash(account.networkId);
  if (pqClass === null) return recorded ?? null;
  const preferences = await deps.preferencesStore.read();
  const rpcUrls = networkRpcUrls(STARKNET_NETWORKS[account.networkId], preferences);
  const chain = await readChain(deps, account, rpcUrls, pqClass);
  if (chain.state.status !== "protected") {
    if (pending) await settleUnseenTurnOn(deps, account, vaultPassphrase, pending, rpcUrls);
    return recorded ?? null;
  }
  const signer: PqSignerRef = {
    mode: chain.state.mode,
    origin: sameFelt(account.classHash, pqClass) ? "created" : "upgraded",
    publicKey: chain.key,
    scheme: chain.state.scheme,
  };
  if (!deps.wallet.recordPqSigner) throw new WalletError(PQ_UNCONFIRMED);
  // The vault re-derives this phrase's key and refuses any other.
  await deps.wallet.recordPqSigner({ accountId: account.id, signer, vaultPassphrase }).catch(() => {
    throw new WalletError(PQ_FOREIGN_KEY);
  });
  return signer;
};
