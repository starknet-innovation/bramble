/**
 * Discovery and restore checks for created protected accounts (issue 1140).
 *
 * A created protected account sits at its own address beside the plain
 * account of the same index: one per creation scheme, under the post-quantum
 * class. The discovery walk previews both schemes per index and lists an
 * address only once the chain shows it deployed or funded, since an unused
 * one belongs to nobody yet. Before a restore writes anything, every
 * post-quantum selection is re-read from the chain and refused unless the
 * signer it names is the one the account holds; the vault then re-derives
 * that key itself. Networks without the post-quantum class scan nothing extra.
 */
import type { TokenConfig, WalletPreferencesStore } from "@bramble/settings/preferences";
import { readPqOnChainState, readPqPublicKey } from "@bramble/starknet/post-quantum-account";
import { withRpcFallback } from "@bramble/starknet/provider";
import { isRecoverableAccountRef } from "@bramble/wallet-model/accounts";
import {
  STARKNET_NETWORKS,
  type StarknetNetworkId,
  sameFelt,
} from "@bramble/wallet-model/networks";
import {
  PQ_MODE_HYBRID,
  PQ_SCHEME_FALCON,
  PQ_SCHEME_SLH_DSA,
  type PqMode,
  type PqScheme,
  pqAccountClassHash,
} from "@bramble/wallet-model/post-quantum";
import {
  isCreationPqCoordinate,
  type RecoveryAccountCandidate,
  type RecoveryAccountSelection,
  type RecoveryPqCoordinate,
} from "@bramble/wallet-model/recovery";
import { readAccountActivity } from "../accounts/account-activity";
import type { WalletStatusReader } from "../accounts/wallet-reader";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import { networkRpcUrls } from "../runtime/runtime-state";

/** The schemes a created protected account can have been created with. */
const PQ_CREATION_SCHEMES: readonly PqScheme[] = [PQ_SCHEME_SLH_DSA, PQ_SCHEME_FALCON];

/** Refusal when a post-quantum pick no longer matches the chain. */
export const PQ_RESTORE_REFUSAL = "This quantum-protected account changed. Search again.";

/** What the chain holds at a protected address: its signer, or none. */
export type PqChainSigner =
  | {
      readonly key: readonly string[];
      readonly mode: PqMode;
      readonly scheme: PqScheme;
      readonly status: "protected";
    }
  | { readonly status: "unprotected" };

/** Reads an account's post-quantum signer. RPC failures propagate. */
type PqChainRead = (
  rpcUrls: readonly string[],
  address: string,
  pqClassHash: string,
) => Promise<PqChainSigner>;

const readPqChain: PqChainRead = (rpcUrls, address, pqClassHash) =>
  withRpcFallback(rpcUrls, async (provider) => {
    const state = await readPqOnChainState(provider, address, pqClassHash);
    return state.status === "protected"
      ? { ...state, key: await readPqPublicKey(provider, address) }
      : state;
  });

/** Collaborators of the post-quantum scan; `pqChain` defaults to the chain. */
export type PqDiscoveryDeps = {
  readonly pqChain?: PqChainRead;
  readonly runtimeRpc: Pick<RuntimeRpc, "getDeploymentStatus" | "getTokenBalances">;
  readonly wallet: Pick<WalletStatusReader, "previewPqAccount">;
};

type PqScanInput = { readonly mnemonic: string; readonly networkId: StarknetNetworkId };

const sameKey = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((felt, index) => sameFelt(felt, right[index] ?? ""));

type PqPreview = NonNullable<WalletStatusReader["previewPqAccount"]>;

// One creation scheme's address at an index, if the chain shows it in use.
const scanPqScheme = async (
  deps: PqDiscoveryDeps,
  scan: {
    readonly pqClass: string;
    readonly preview: PqPreview;
    readonly rpcUrls: readonly string[];
  },
  coordinate: PqScanInput & { readonly accountIndex: number },
  addressScheme: PqScheme,
  tokens: readonly TokenConfig[],
): Promise<RecoveryAccountCandidate | null> => {
  const { account } = await scan.preview({ ...coordinate, scheme: addressScheme });
  if (!isRecoverableAccountRef(account)) return null;
  const { rpcUrls } = scan;
  const activity = await readAccountActivity(deps.runtimeRpc, {
    accountAddress: account.address,
    rpcUrls,
    tokens,
  });
  if (!activity.deployed) {
    const pq = { addressScheme, mode: PQ_MODE_HYBRID, scheme: addressScheme } as const;
    return activity.funded ? { account, deployed: false, funded: true, pq } : null;
  }
  const signer = await (deps.pqChain ?? readPqChain)(rpcUrls, account.address, scan.pqClass);
  if (signer.status !== "protected") return null;
  const pq = { addressScheme, mode: signer.mode, scheme: signer.scheme };
  return { account, deployed: true, funded: false, pq };
};

/**
 * The created protected accounts at one index that the chain shows deployed
 * or funded. Bounded: two previews and at most two chain reads per scheme.
 * A deployed address the post-quantum class no longer runs is not listed,
 * since the wallet could not sign for it. Empty where the network has no
 * post-quantum class or Krusty no post-quantum signer.
 */
export const scanPqRecoveryIndex = async (
  deps: PqDiscoveryDeps,
  input: PqScanInput,
  accountIndex: number,
  tokens: readonly TokenConfig[],
  rpcUrls: readonly string[],
): Promise<readonly RecoveryAccountCandidate[]> => {
  const pqClass = pqAccountClassHash(input.networkId);
  const preview = deps.wallet.previewPqAccount;
  if (pqClass === null || preview === undefined) return [];
  const found: RecoveryAccountCandidate[] = [];
  for (const addressScheme of PQ_CREATION_SCHEMES) {
    const scan = { pqClass, preview, rpcUrls };
    const candidate = await scanPqScheme(
      deps,
      scan,
      { ...input, accountIndex },
      addressScheme,
      tokens,
    );
    if (candidate) found.push(candidate);
  }
  return found;
};

// Whether the chain still holds exactly the signer a post-quantum pick names.
const pqPickHolds = async (
  deps: PqDiscoveryDeps,
  scan: {
    readonly pqClass: string;
    readonly preview: PqPreview;
    readonly rpcUrls: readonly string[];
  },
  coordinate: PqScanInput & { readonly accountIndex: number },
  pq: RecoveryPqCoordinate,
): Promise<boolean> => {
  const { account } = await scan.preview({ ...coordinate, scheme: pq.addressScheme });
  const deployed = await deps.runtimeRpc.getDeploymentStatus({
    accountAddress: account.address,
    rpcUrls: scan.rpcUrls,
  });
  if (!deployed) return isCreationPqCoordinate(pq);
  const signer = await (deps.pqChain ?? readPqChain)(scan.rpcUrls, account.address, scan.pqClass);
  if (signer.status !== "protected" || signer.scheme !== pq.scheme || signer.mode !== pq.mode) {
    return false;
  }
  const expected = await scan.preview({ ...coordinate, scheme: pq.scheme });
  return sameKey(signer.key, expected.publicKey);
};

/**
 * Re-proves every post-quantum selection against the chain before a restore
 * writes. A deployed account must run the post-quantum class with exactly the
 * selected scheme and mode, and hold this phrase's key for that scheme; an
 * undeployed one must still be at its creation signer. Returns a refusal, or
 * null when every selection holds. RPC failures propagate (fail closed).
 */
export const verifyPqSelections = async (
  deps: PqDiscoveryDeps & { readonly preferencesStore: Pick<WalletPreferencesStore, "read"> },
  input: PqScanInput & { readonly selections: readonly RecoveryAccountSelection[] },
): Promise<{ readonly error: string } | null> => {
  const picks = input.selections.flatMap((selection) =>
    selection.pq === undefined ? [] : [{ accountIndex: selection.accountIndex, pq: selection.pq }],
  );
  if (picks.length === 0) return null;
  const pqClass = pqAccountClassHash(input.networkId);
  const preview = deps.wallet.previewPqAccount;
  if (pqClass === null || preview === undefined) return { error: PQ_RESTORE_REFUSAL };
  const preferences = await deps.preferencesStore.read();
  const rpcUrls = networkRpcUrls(STARKNET_NETWORKS[input.networkId], preferences);
  const coordinate = { mnemonic: input.mnemonic, networkId: input.networkId };
  for (const { accountIndex, pq } of picks) {
    const holds = await pqPickHolds(
      deps,
      { pqClass, preview, rpcUrls },
      { ...coordinate, accountIndex },
      pq,
    );
    if (!holds) return { error: PQ_RESTORE_REFUSAL };
  }
  return null;
};
