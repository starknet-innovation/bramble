/**
 * Quantum protection messages (issue 1140). Privileged: extension pages only,
 * absent from the dapp allowlist.
 *
 * - `wallet.quantumStatus` reports the active account's protection from the
 *   chain. When the chain shows protection the vault has not recorded (just
 *   turned on, or a restored wallet), the signer is recorded only if the key
 *   the chain holds is the one this wallet's phrase derives for that scheme;
 *   anything else is "unknown", never "on".
 * - `wallet.quantumPrepare` derives the key, signs its proof, builds exactly
 *   `[upgrade, initialize_pq]` (hybrid) and prices it; the fee is frozen with
 *   the calls for one confirm.
 * - `wallet.quantumExecute` claims that preparation once, by the unguessable
 *   id the panel displayed and only under the same unlock, and submits it,
 *   Stark-signed, within the frozen fee. A lost reply is "status unknown".
 */
import { WalletError, walletErrorMessage } from "@bramble/core/errors";
import { hasOnlyKnownKeys, isRecord } from "@bramble/core/json";
import type { FeeEstimate } from "@bramble/starknet/fee-bounds";
import { type PqOnChainState, pqUpgradeCalls } from "@bramble/starknet/post-quantum-account";
import { IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import { systemClock } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS, sameFelt } from "@bramble/wallet-model/networks";
import {
  isPqScheme,
  LEGACY_SEPOLIA_PQ_CLASS,
  PQ_MODE_HYBRID,
  type PqScheme,
  pqAccountClassHash,
  samePqPublicKey,
} from "@bramble/wallet-model/post-quantum";
import { submissionUnknownResponse } from "@bramble/wallet-protocol/submission-unknown";
import { currentArgentSignerRecords } from "../multisig/multisig-membership";
import { readTypeOnlyInput } from "../routing/message-inputs";
import {
  activeAccountContext,
  networkRpcUrls,
  observedAccountContext,
} from "../runtime/runtime-state";
import type { RuntimeResponse } from "../runtime/runtime-types";
import { captureSessionAuthorization } from "../runtime/session";
import { afterBroadcast, recordSubmittedActivity } from "../transactions/activity-recording";
import { PQ_ACTIVATION_LOCKS, type PqActivationLocks } from "./pq-activation-lock";
import { type QuantumChainRead, readQuantumChain, signingPolicy } from "./pq-guard";
import { createQuantumPreparations, type QuantumPreparationStore } from "./quantum-preparations";
import { signerForContext } from "./wallet-ops";
import type { WalletOpsDeps } from "./wallet-ops-deps";

type Preparation = {
  readonly accountId: string;
  readonly calls: ReturnType<typeof pqUpgradeCalls>;
  readonly networkId: AccountRef["networkId"];
  readonly publicKey: readonly string[];
  readonly reviewedFee: FeeEstimate;
  readonly scheme: PqScheme;
};

/** Collaborators beyond the wallet's own; both default to production. */
export type QuantumOpsDeps = WalletOpsDeps & {
  /** The turn-on locks the signing wrapper reads; production shares one set. */
  readonly pqLocks?: PqActivationLocks;
  readonly quantumChain?: QuantumChainRead;
  readonly quantumPreparations?: QuantumPreparationStore<Preparation>;
};

const PREPARATIONS = createQuantumPreparations<Preparation>();
const SUMMARY = "Turn on quantum protection";
const REVIEW_AGAIN = { error: "Review quantum protection again." } as const;
const UNAVAILABLE = "Quantum protection isn't available for this account";
const TURN_ON_REFUSED = "Couldn't turn on quantum protection. Nothing was sent.";
const TURN_ON_UNKNOWN = "quantum protection status unknown";
const UNREADABLE = { error: "Couldn't read this account's protection. Try again." } as const;

const isOwnAccount = (account: AccountRef): boolean =>
  account.accountContractType === "openzeppelin" &&
  account.derivation.kind === "starknet-bip44" &&
  account.derivation.addressIndex === 0;

// An account whose Stark key co-signs a watched Argent multisig cannot be
// protected: the multisig verifies a member's bare `[r, s]`, which the vault
// refuses for a protected account, and protection cannot be turned off.
// Membership is each multisig's live signer list, the check multisig signing
// itself makes; the stored list can be missing or stale. A multisig or store
// that cannot be read refuses too (fail closed); no store means this wallet
// watches no multisigs.
const signsForMultisig = async (deps: QuantumOpsDeps, account: AccountRef): Promise<boolean> => {
  if (!deps.multisigStore) return false;
  try {
    if (!deps.runtimeRpc.multisig) return true;
    const signed = await currentArgentSignerRecords(deps, account, account.networkId);
    return signed.unreadable || signed.records.length > 0;
  } catch {
    return true;
  }
};

const rpcUrlsFor = async (deps: QuantumOpsDeps, networkId: AccountRef["networkId"]) =>
  networkRpcUrls(STARKNET_NETWORKS[networkId], await deps.preferencesStore.read());

// Records a chain-confirmed signer the vault lacks. The vault re-derives the
// key from the phrase and refuses a mismatch; a pending turn-on it does not
// settle (compare-and-set) is not overridden. Either is reported unknown.
const recordConfirmed = async (
  deps: QuantumOpsDeps,
  account: AccountRef,
  vaultPassphrase: string,
  chain: { readonly key: readonly string[]; readonly state: PqOnChainState },
): Promise<RuntimeResponse> => {
  if (chain.state.status !== "protected" || !deps.wallet.recordPqSigner) {
    return { ok: true, quantum: { kind: "unknown" } };
  }
  const { mode, scheme } = chain.state;
  const pqClass = pqAccountClassHash(account.networkId);
  const origin =
    pqClass !== null &&
    (sameFelt(account.classHash, pqClass) ||
      (account.networkId === "SN_SEPOLIA" && sameFelt(account.classHash, LEGACY_SEPOLIA_PQ_CLASS)))
      ? "created"
      : "upgraded";
  const recorded = await deps.wallet
    .recordPqSigner({
      accountId: account.id,
      signer: { mode, origin, publicKey: chain.key, scheme },
      vaultPassphrase,
    })
    .catch(() => false);
  // Ordinary signatures in flight for this account abort from here on.
  if (recorded) (deps.pqLocks ?? PQ_ACTIVATION_LOCKS).advance(account.id);
  return { ok: true, quantum: recorded ? { kind: "on", scheme } : { kind: "unknown" } };
};

const statusResponse = async (deps: QuantumOpsDeps): Promise<RuntimeResponse> => {
  const context = await observedAccountContext(deps.wallet, deps.session, deps.preferencesStore);
  if (context.error !== undefined) return { error: context.error };
  const { account, networkId, vaultPassphrase } = context;
  const pqClass = pqAccountClassHash(networkId);
  if (pqClass === null || !deps.wallet.readPqState) {
    return { ok: true, quantum: { kind: "unavailable" } };
  }
  if (account.accountContractType === "argent" || account.accountContractType === "braavos") {
    return { ok: true, quantum: { kind: "imported", scheme: 1 } };
  }
  if (!isOwnAccount(account)) return { ok: true, quantum: { kind: "unavailable" } };
  return ownAccountStatus(deps, account, vaultPassphrase, pqClass);
};

// An own OpenZeppelin account: a pending turn-on is settled first (by the
// signing policy, on what the chain shows); one still unsettled is unknown.
// Then "on" only when a protected chain read matches the recorded signer's
// scheme, mode AND key; a chain-protected account with no record is
// reconciled through the vault; anything else is off or unknown, never "on".
const ownAccountStatus = async (
  deps: QuantumOpsDeps,
  account: AccountRef,
  vaultPassphrase: string,
  pqClass: string,
): Promise<RuntimeResponse> => {
  const guard = { ...deps, ...(deps.quantumChain ? { chain: deps.quantumChain } : {}) };
  const policy = await signingPolicy(guard, account, vaultPassphrase);
  if (policy.kind === "blocked") return { ok: true, quantum: { kind: "unknown" } };
  const chain = await (deps.quantumChain ?? readQuantumChain)(
    await rpcUrlsFor(deps, account.networkId),
    account.address,
    pqClass,
  ).catch(() => null);
  if (chain === null) return UNREADABLE;
  const { pending, signer } =
    (await deps.wallet.readPqState?.({ accountId: account.id, vaultPassphrase })) ?? {};
  if (pending !== undefined) return { ok: true, quantum: { kind: "unknown" } };
  if (chain.state.status !== "protected") {
    // A recorded signer the chain no longer shows is not reported as off.
    return { ok: true, quantum: signer ? { kind: "unknown" } : { kind: "off", scheme: 1 } };
  }
  if (signer === undefined) return recordConfirmed(deps, account, vaultPassphrase, chain);
  const matches =
    signer.scheme === chain.state.scheme &&
    signer.mode === chain.state.mode &&
    samePqPublicKey(signer.publicKey, chain.key);
  return {
    ok: true,
    quantum: matches ? { kind: "on", scheme: signer.scheme } : { kind: "unknown" },
  };
};

const readPrepareInput = (message: unknown): PqScheme | null =>
  isRecord(message) &&
  hasOnlyKnownKeys(message, ["scheme", "type"]) &&
  message["type"] === "wallet.quantumPrepare" &&
  isPqScheme(message["scheme"])
    ? message["scheme"]
    : null;

const readExecuteInput = (message: unknown): string | null =>
  isRecord(message) &&
  hasOnlyKnownKeys(message, ["preparationId", "type"]) &&
  message["type"] === "wallet.quantumExecute" &&
  typeof message["preparationId"] === "string" &&
  message["preparationId"].length <= 200
    ? message["preparationId"]
    : null;

const prepareResponse = async (
  deps: QuantumOpsDeps,
  scheme: PqScheme,
): Promise<RuntimeResponse> => {
  // The preparation is bound to this unlock: a lock or re-unlock voids it.
  const authorized = captureSessionAuthorization(deps.session);
  const context = await activeAccountContext(deps.wallet, deps.session, deps.preferencesStore);
  if (context.error !== undefined) return { error: context.error };
  const { account, networkId, vaultPassphrase } = context;
  const pqClass = pqAccountClassHash(networkId);
  if (pqClass === null || !isOwnAccount(account) || !deps.wallet.preparePqSigner) {
    return { error: UNAVAILABLE };
  }
  if (await signsForMultisig(deps, account)) return { error: UNAVAILABLE };
  const prepared = await deps.wallet.preparePqSigner({
    accountId: account.id,
    chainId: STARKNET_NETWORKS[networkId].chainId,
    scheme,
    vaultPassphrase,
  });
  const calls = pqUpgradeCalls({
    accountAddress: account.address,
    mode: PQ_MODE_HYBRID,
    pqClassHash: pqClass,
    proof: prepared.proof,
    publicKey: prepared.publicKey,
    scheme,
  });
  const reviewedFee = await deps.runtimeRpc
    .estimateInvokeFee({
      account,
      calls,
      rpcUrls: await rpcUrlsFor(deps, networkId),
      signHash: signerForContext(deps, context),
    })
    .catch(() => null);
  if (!reviewedFee) {
    return { error: "Couldn't estimate the network fee, so nothing was signed. Try again." };
  }
  const id = (deps.quantumPreparations ?? PREPARATIONS).put(
    { accountId: account.id, calls, networkId, publicKey: prepared.publicKey, reviewedFee, scheme },
    authorized,
  );
  return { ok: true, quantumPreparation: { id, reviewedFee, scheme } };
};

const executeResponse = async (deps: QuantumOpsDeps, id: string): Promise<RuntimeResponse> => {
  // Only the exact id the panel displayed, once, under the unlock it was
  // prepared in.
  const preparation = (deps.quantumPreparations ?? PREPARATIONS).take(id);
  if (!preparation) return REVIEW_AGAIN;
  const authorized = captureSessionAuthorization(deps.session);
  const context = await activeAccountContext(deps.wallet, deps.session, deps.preferencesStore);
  if (context.error !== undefined) return { error: context.error };
  const { account, networkId } = context;
  if (account.id !== preparation.accountId || networkId !== preparation.networkId) {
    return REVIEW_AGAIN;
  }
  if (await signsForMultisig(deps, account)) return { error: UNAVAILABLE };
  return submitTurnOn(deps, context, preparation, authorized.isCurrent);
};

// Submits the frozen calls within the frozen fee and files them in Activity.
const submitTurnOn = async (
  deps: QuantumOpsDeps,
  context: { readonly account: AccountRef; readonly vaultPassphrase: string },
  preparation: Preparation,
  isAuthorized: () => boolean,
): Promise<RuntimeResponse> => {
  const { account } = context;
  const { networkId } = account;
  const record = (hash: string) =>
    recordSubmittedActivity(deps.activity, {
      accountId: account.id,
      hash,
      kind: "invoke",
      networkId,
      summary: SUMMARY,
    });
  let signedHash: string | undefined;
  // The account's lock for the whole turn-on: every other signature for it
  // waits, and one already in flight aborts at its signing boundary. Only
  // this signer may sign meanwhile.
  const signHash = signerForContext(deps, context);
  let release: (() => void) | undefined;
  try {
    release = (deps.pqLocks ?? PQ_ACTIVATION_LOCKS).begin(account.id, signHash);
    const result = await deps.runtimeRpc.submitInvokeTransaction({
      account,
      calls: preparation.calls,
      isAuthorized,
      // Before it is sent, so a crash between the two can't leave the account
      // free to sign Stark-only: until the chain settles this turn-on, the
      // account signs nothing (./pq-guard). A failed write aborts the send.
      onSigned: async (signed) => {
        if (!deps.wallet.markPqPending) throw new WalletError(UNAVAILABLE);
        await deps.wallet.markPqPending({
          accountId: account.id,
          pending: {
            mode: PQ_MODE_HYBRID,
            publicKey: preparation.publicKey,
            scheme: preparation.scheme,
            since: (deps.now ?? systemClock)(),
            transactionHash: signed.transactionHash,
          },
          vaultPassphrase: context.vaultPassphrase,
        });
        signedHash = signed.transactionHash;
      },
      reviewedFee: preparation.reviewedFee,
      rpcUrls: await rpcUrlsFor(deps, networkId),
      signHash,
    });
    await afterBroadcast(() => record(result.transactionHash));
    return { ok: true, transactionHash: result.transactionHash };
  } catch (error) {
    return turnOnFailure(deps, context, error, signedHash, record);
  } finally {
    release?.();
  }
};

// JSON-RPC answers by which the node refused to take the transaction at all:
// resources, balance, validation, compilation, size, non-account and version
// errors. Not nonce (52) or duplicate (59): those can mean an earlier
// attempt of this very transaction landed or is pending.
const NODE_REFUSAL_CODES: ReadonlySet<number> = new Set([53, 54, 55, 56, 57, 58, 61, 62]);

const isNodeRefusal = (error: unknown): boolean => {
  const base = (error as { readonly baseError?: unknown } | null)?.baseError;
  return isRecord(base) && typeof base["code"] === "number" && NODE_REFUSAL_CODES.has(base["code"]);
};

// How a failed turn-on answers (review finding 7): never a raw message. A
// curated WalletError, or a node answer that refused the transaction
// outright, is a certain refusal, so nothing is pending and the pending
// record is dropped (a refused turn-on must not lock the account). Anything
// else after signing may have been sent: it keeps the indeterminate state,
// the transaction hash and the pending turn-on, which the signing policy
// drops once the chain shows it never landed. Before signing, nothing was
// sent.
const turnOnFailure = async (
  deps: QuantumOpsDeps,
  context: { readonly account: AccountRef; readonly vaultPassphrase: string },
  error: unknown,
  signedHash: string | undefined,
  record: (hash: string) => Promise<void>,
): Promise<RuntimeResponse> => {
  const indeterminate =
    error instanceof IndeterminateRpcWriteError ||
    (!(error instanceof WalletError) && !isNodeRefusal(error) && signedHash !== undefined);
  if (indeterminate) {
    if (signedHash !== undefined) await afterBroadcast(() => record(signedHash));
    return submissionUnknownResponse(walletErrorMessage(error, TURN_ON_UNKNOWN), signedHash);
  }
  if (signedHash !== undefined) {
    await deps.wallet
      .clearPqPending?.({
        accountId: context.account.id,
        transactionHash: signedHash,
        vaultPassphrase: context.vaultPassphrase,
      })
      .catch(() => undefined);
  }
  return { error: walletErrorMessage(error, TURN_ON_REFUSED) };
};

/** Handles the quantum protection messages; returns null for every other type. */
export const handleQuantumOps = async (
  deps: QuantumOpsDeps,
  messageType: string,
  message: unknown,
): Promise<RuntimeResponse | null> => {
  if (messageType === "wallet.quantumStatus") {
    return readTypeOnlyInput(message, "wallet.quantumStatus")
      ? statusResponse(deps)
      : { error: "invalid quantum protection request" };
  }
  if (messageType === "wallet.quantumPrepare") {
    const scheme = readPrepareInput(message);
    return scheme === null
      ? { error: "invalid quantum protection request" }
      : prepareResponse(deps, scheme);
  }
  if (messageType === "wallet.quantumExecute") {
    const id = readExecuteInput(message);
    return id === null
      ? { error: "invalid quantum protection request" }
      : executeResponse(deps, id);
  }
  return null;
};
