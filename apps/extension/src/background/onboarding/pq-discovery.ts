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
import { readPqObservation } from "@bramble/starknet/post-quantum-account";
import { withRpcFallback } from "@bramble/starknet/provider";
import { isRecoverableAccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS, type StarknetNetworkId } from "@bramble/wallet-model/networks";
import {
  PQ_MODE_HYBRID,
  PQ_SCHEME_FALCON,
  PQ_SCHEME_SLH_DSA,
  type PqMode,
  type PqScheme,
  pqAccountClassHash,
  samePqPublicKey,
} from "@bramble/wallet-model/post-quantum";
import {
  isCreationPqCoordinate,
  type RecoveryAccountCandidate,
  type RecoveryAccountSelection,
  type RecoveryPqCoordinate,
  selectionDerivation,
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
  | { readonly status: "unprotected" }
  | { readonly status: "undeployed" };

/** Reads an account's post-quantum signer. RPC failures propagate. */
type PqChainRead = (
  rpcUrls: readonly string[],
  address: string,
  pqClassHash: string,
) => Promise<PqChainSigner>;

// Class, scheme, mode and key at one pinned block.
const readPqChain: PqChainRead = (rpcUrls, address, pqClassHash) =>
  withRpcFallback(rpcUrls, async (provider) => {
    const { key, state } = await readPqObservation(provider, address, pqClassHash);
    return state.status === "protected" ? { ...state, key } : state;
  });

/** Collaborators of the post-quantum scan; `pqChain` defaults to the chain. */
export type PqDiscoveryDeps = {
  readonly pqChain?: PqChainRead | undefined;
  readonly runtimeRpc: Pick<RuntimeRpc, "getDeploymentStatus" | "getTokenBalances">;
  readonly wallet: Pick<WalletStatusReader, "previewPqAccount">;
};

type PqScanInput = { readonly mnemonic: string; readonly networkId: StarknetNetworkId };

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
  legacySepolia?: true,
): Promise<RecoveryAccountCandidate | null> => {
  const version = legacySepolia ? { legacySepolia } : {};
  const { account } = await scan.preview({ ...coordinate, scheme: addressScheme, ...version });
  if (!isRecoverableAccountRef(account)) return null;
  const { rpcUrls } = scan;
  const activity = await readAccountActivity(deps.runtimeRpc, {
    accountAddress: account.address,
    rpcUrls,
    tokens,
  });
  if (!activity.deployed) {
    const pq = { ...version, addressScheme, mode: PQ_MODE_HYBRID, scheme: addressScheme } as const;
    return activity.funded ? { account, deployed: false, funded: true, pq } : null;
  }
  const signer = await (deps.pqChain ?? readPqChain)(rpcUrls, account.address, scan.pqClass);
  if (signer.status !== "protected") return null;
  const pq = { ...version, addressScheme, mode: signer.mode, scheme: signer.scheme };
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
    if (input.networkId === "SN_SEPOLIA") {
      const legacy = await scanPqScheme(
        deps,
        scan,
        { ...input, accountIndex },
        addressScheme,
        tokens,
        true,
      );
      if (legacy) found.push(legacy);
    }
  }
  return found;
};

// "Undeployed" accepts a pick at its creation signer with no chain signer to
// check, so it is corroborated before it is believed (review finding 5): the
// first two distinct endpoints must both say so (SNF's own nodes on the
// built-in networks; never a third-party one), and with a single endpoint the
// class read must answer contract not found too. Either saying "deployed"
// means deployed, and the signer is then checked against the chain. A failed
// read is never taken for "undeployed": RPC errors propagate.
const corroboratedUndeployed = async (
  deps: PqDiscoveryDeps,
  scan: { readonly pqClass: string; readonly rpcUrls: readonly string[] },
  address: string,
): Promise<boolean> => {
  const witnesses = [...new Set(scan.rpcUrls)].slice(0, 2);
  for (const url of witnesses) {
    const deployed = await deps.runtimeRpc.getDeploymentStatus({
      accountAddress: address,
      rpcUrls: [url],
    });
    if (deployed) return false;
  }
  if (witnesses.length > 1) return true;
  const state = await (deps.pqChain ?? readPqChain)(scan.rpcUrls, address, scan.pqClass);
  return state.status === "undeployed";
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
  if (pq.legacySepolia && coordinate.networkId !== "SN_SEPOLIA") return false;
  const { account } = await scan.preview({
    ...coordinate,
    scheme: pq.addressScheme,
    ...(pq.legacySepolia ? { legacySepolia: true } : {}),
  });
  if (await corroboratedUndeployed(deps, scan, account.address)) {
    return isCreationPqCoordinate(pq);
  }
  const signer = await (deps.pqChain ?? readPqChain)(scan.rpcUrls, account.address, scan.pqClass);
  if (signer.status !== "protected" || signer.scheme !== pq.scheme || signer.mode !== pq.mode) {
    return false;
  }
  const expected = await scan.preview({ ...coordinate, scheme: pq.scheme });
  return samePqPublicKey(signer.key, expected.publicKey);
};

// Whether two reads agree on the signer: both protected by the same scheme,
// mode and key, or neither protected. Unprotected and undeployed agree, since
// either restores the account as it is.
const sameSigner = (a: PqChainSigner, b: PqChainSigner): boolean =>
  a.status === "protected" && b.status === "protected"
    ? a.scheme === b.scheme && a.mode === b.mode && samePqPublicKey(a.key, b.key)
    : a.status !== "protected" && b.status !== "protected";

// An own pick read as unprotected restores with no signer, so the signer is
// corroborated like "undeployed" above: the first two distinct endpoints are
// read and must agree, and a disagreement (one node lagging an upgrade) is
// null, refusing the restore rather than letting either node decide. With a
// single endpoint its answer stands. RPC errors propagate.
const corroboratedSigner = async (
  deps: PqDiscoveryDeps,
  scan: { readonly pqClass: string; readonly rpcUrls: readonly string[] },
  address: string,
): Promise<PqChainSigner | null> => {
  const read = deps.pqChain ?? readPqChain;
  const [primary, second] = [...new Set(scan.rpcUrls)];
  if (primary === undefined || second === undefined) {
    return read(scan.rpcUrls, address, scan.pqClass);
  }
  const [first, other] = await Promise.all([
    read([primary], address, scan.pqClass),
    read([second], address, scan.pqClass),
  ]);
  return sameSigner(first, other) ? first : null;
};

/** Refusal when an own account is protected by a key this phrase doesn't hold. */
export const PQ_FOREIGN_KEY_REFUSAL =
  "This account is protected by a key this phrase doesn't hold, so it can't be restored here.";

// An own OpenZeppelin pick at its plain address: upgraded in place or not.
// Read at exactly the coordinate the vault restores (its class, key ladder and
// any owner-matched address), so what is checked is what is written. Protected
// with this phrase's key → the signer the vault must record with it; protected
// with any other key, or on a ladder this wallet cannot protect → refused;
// unprotected or undeployed (contract not found) → restored as it is; two
// endpoints disagreeing about the signer → refused.
const resolveUpgrade = async (
  deps: PqResolveDeps,
  scan: {
    readonly pqClass: string;
    readonly preview: PqPreview;
    readonly rpcUrls: readonly string[];
  },
  coordinate: PqScanInput,
  selection: RecoveryAccountSelection,
): Promise<RecoveryAccountSelection | { readonly error: string }> => {
  const { pqUpgraded: _ignored, ...plain } = selection;
  if (selection.accountContractType !== "openzeppelin" || selection.pq !== undefined) {
    return plain;
  }
  if (deps.wallet.previewAccount === undefined) return { error: PQ_RESTORE_REFUSAL };
  const derivation = selectionDerivation(selection);
  const account = await deps.wallet.previewAccount({
    accountContractType: "openzeppelin",
    accountIndex: selection.accountIndex,
    ...(selection.classHash === undefined ? {} : { classHash: selection.classHash }),
    derivation,
    mnemonic: coordinate.mnemonic,
    networkId: coordinate.networkId,
  });
  const address = selection.address ?? account.address;
  const signer = await corroboratedSigner(deps, scan, address);
  if (signer === null) return { error: PQ_RESTORE_REFUSAL };
  if (signer.status !== "protected") return plain;
  if (derivation !== "starknet-bip44") return { error: PQ_FOREIGN_KEY_REFUSAL };
  const expected = await scan.preview({
    ...coordinate,
    accountIndex: selection.accountIndex,
    scheme: signer.scheme,
  });
  return samePqPublicKey(signer.key, expected.publicKey)
    ? { ...plain, pqUpgraded: { mode: signer.mode, scheme: signer.scheme } }
    : { error: PQ_FOREIGN_KEY_REFUSAL };
};

/** Collaborators of {@link resolvePqSelections}. */
type PqResolveDeps = PqDiscoveryDeps & {
  readonly preferencesStore: Pick<WalletPreferencesStore, "read">;
  readonly wallet: Pick<WalletStatusReader, "previewAccount" | "previewPqAccount">;
};

// Selections that cannot be restored when the post-quantum class or the
// wallet's previews are missing: a created protected pick anywhere, and on a
// network with the class, an own account that may be protected there.
const uncheckable = (
  selections: readonly RecoveryAccountSelection[],
  pqClass: string | null,
): boolean =>
  selections.some(
    (selection) =>
      selection.pq !== undefined ||
      (pqClass !== null && selection.accountContractType === "openzeppelin"),
  );

/**
 * Re-proves every selection against the chain before a restore writes, and
 * returns the selections the vault must write.
 *
 * - A created protected pick (`pq`) must still run the post-quantum class
 *   with exactly the selected scheme and mode and hold this phrase's key for
 *   that scheme; an undeployed one must still be at its creation signer.
 * - An own OpenZeppelin pick upgraded in place gains `pqUpgraded` from the
 *   chain, so the vault records its signer in the same write; one protected
 *   by a key this phrase doesn't hold is refused. Any `pqUpgraded` in the
 *   request is discarded: only the chain sets it.
 *
 * Networks without the post-quantum class pass selections through with no
 * `pqUpgraded`; on one with it, a wallet that cannot preview the accounts
 * refuses rather than pass an own account through unchecked. RPC failures
 * propagate (fail closed); only a positive contract-not-found is "undeployed". Independent of the
 * `pq.accounts` flag, which gates UI only.
 */
export const resolvePqSelections = async (
  deps: PqResolveDeps,
  input: PqScanInput & { readonly selections: readonly RecoveryAccountSelection[] },
): Promise<{ readonly error: string } | { readonly selections: RecoveryAccountSelection[] }> => {
  const stripped = input.selections.map(({ pqUpgraded: _ignored, ...selection }) => selection);
  const pqClass = pqAccountClassHash(input.networkId);
  const preview = deps.wallet.previewPqAccount;
  if (pqClass === null || preview === undefined) {
    return uncheckable(input.selections, pqClass)
      ? { error: PQ_RESTORE_REFUSAL }
      : { selections: stripped };
  }
  const preferences = await deps.preferencesStore.read();
  const rpcUrls = networkRpcUrls(STARKNET_NETWORKS[input.networkId], preferences);
  const scan = { pqClass, preview, rpcUrls };
  const coordinate = { mnemonic: input.mnemonic, networkId: input.networkId };
  const selections: RecoveryAccountSelection[] = [];
  for (const selection of stripped) {
    if (selection.pq !== undefined) {
      const at = { ...coordinate, accountIndex: selection.accountIndex };
      if (!(await pqPickHolds(deps, scan, at, selection.pq))) return { error: PQ_RESTORE_REFUSAL };
      selections.push(selection);
      continue;
    }
    const resolved = await resolveUpgrade(deps, scan, coordinate, selection);
    if ("error" in resolved) return resolved;
    selections.push(resolved);
  }
  return { selections };
};
