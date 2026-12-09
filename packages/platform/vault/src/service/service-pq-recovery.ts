/**
 * Recovery of created protected accounts (issue 1140). A created account's
 * address commits to the Stark key and the post-quantum key of the scheme it
 * was created with, under the post-quantum class, so discovery and restore
 * re-derive both from the phrase. A restored account always carries its
 * post-quantum signer: without it the wallet would sign Stark-only, which the
 * account refuses.
 */
import { RefusedBeforeWrite } from "@bramble/core/errors";
import { pqAccountDeployment } from "@bramble/starknet/post-quantum-account";
import type { RecoverableAccountRef } from "@bramble/wallet-model/accounts";
import type { StarknetNetworkId } from "@bramble/wallet-model/networks";
import {
  LEGACY_SEPOLIA_PQ_CLASS,
  PQ_MODE_HYBRID,
  type PqScheme,
  type PqSignerRef,
  pqAccountClassHash,
} from "@bramble/wallet-model/post-quantum";
import type {
  RecoveryAccountSelection,
  RecoveryPqCoordinate,
  RecoveryPqUpgrade,
} from "@bramble/wallet-model/recovery";
import { type AccountDerivationResult, deriveAccount } from "../accounts/accounts";
import type { KmsPort } from "../kms-port";

const PQ_RECOVERY_UNAVAILABLE = "Quantum-protected accounts can't be restored here";

type PqBase = {
  readonly legacySepolia?: true;
  readonly accountIndex: number;
  readonly mnemonic: string;
  readonly networkId: StarknetNetworkId;
  readonly seedId?: string;
};

const pqDerivation = (kms: KmsPort, networkId: StarknetNetworkId) => {
  const derive = kms.derivePqPublicKey;
  const classHash = pqAccountClassHash(networkId);
  if (derive === undefined || classHash === null) {
    throw new RefusedBeforeWrite(PQ_RECOVERY_UNAVAILABLE);
  }
  return { classHash, derive };
};

// The plain account of the same coordinate, moved to the address its creation
// scheme's key commits to under the post-quantum class.
const derivePqAccount = async (
  kms: KmsPort,
  base: PqBase,
  addressScheme: PqScheme,
): Promise<AccountDerivationResult & { readonly addressKey: readonly string[] }> => {
  const current = pqDerivation(kms, base.networkId);
  if (base.legacySepolia && base.networkId !== "SN_SEPOLIA")
    throw new RefusedBeforeWrite(PQ_RECOVERY_UNAVAILABLE);
  const classHash = base.legacySepolia ? LEGACY_SEPOLIA_PQ_CLASS : current.classHash;
  const { derive } = current;
  const plain = await deriveAccount(kms, {
    accountContractType: "openzeppelin",
    accountIndex: base.accountIndex,
    derivation: "starknet-bip44",
    mnemonic: base.mnemonic,
    networkId: base.networkId,
    ...(base.seedId === undefined ? {} : { seedId: base.seedId }),
  });
  const addressKey = await derive(base.mnemonic, addressScheme, base.accountIndex);
  const deployment = pqAccountDeployment(
    plain.account.publicKeyX,
    addressScheme,
    PQ_MODE_HYBRID,
    addressKey,
    classHash,
  );
  return {
    ...plain,
    account: {
      ...plain.account,
      address: deployment.contractAddress,
      classHash: deployment.classHash,
      id: `${base.networkId}:${deployment.contractAddress}`,
    },
    addressKey,
  };
};

/**
 * Public preview of the created protected account at a coordinate, for the
 * read-only discovery walk. Returns the account and the post-quantum key its
 * address commits to; nothing secret leaves the vault.
 */
export const previewPqAccount = async (
  kms: KmsPort,
  input: PqBase & { readonly scheme: PqScheme },
): Promise<{ readonly account: RecoverableAccountRef; readonly publicKey: readonly string[] }> => {
  const { account, addressKey } = await derivePqAccount(kms, input, input.scheme);
  return { account: account as RecoverableAccountRef, publicKey: addressKey };
};

/**
 * Derives a selected created protected account with the signer the chain
 * reports today (verified by the background before this write). The key of
 * the current scheme is re-derived here, never taken from the request.
 */
export const derivePqSelection = async (
  kms: KmsPort,
  selection: RecoveryAccountSelection & { readonly pq: RecoveryPqCoordinate },
  base: Omit<PqBase, "accountIndex">,
): Promise<AccountDerivationResult & { readonly pqSigner: PqSignerRef }> => {
  const derived = await derivePqAccount(
    kms,
    {
      ...base,
      accountIndex: selection.accountIndex,
      ...(selection.pq.legacySepolia ? { legacySepolia: true } : {}),
    },
    selection.pq.addressScheme,
  );
  const { derive } = pqDerivation(kms, base.networkId);
  const publicKey =
    selection.pq.scheme === selection.pq.addressScheme
      ? derived.addressKey
      : await derive(base.mnemonic, selection.pq.scheme, selection.accountIndex);
  const { addressKey: _addressKey, ...result } = derived;
  return {
    ...result,
    pqSigner: {
      mode: selection.pq.mode,
      origin: "created",
      publicKey,
      scheme: selection.pq.scheme,
    },
  };
};

/**
 * The signer of an own account upgraded in place, for a restore. The chain's
 * scheme and mode were checked by the background against this phrase's key
 * before this write; the key itself is re-derived here, never taken from the
 * request, and the address stays the plain account's.
 */
export const derivePqUpgradeSigner = async (
  kms: KmsPort,
  upgrade: RecoveryPqUpgrade,
  base: Pick<PqBase, "accountIndex" | "mnemonic" | "networkId">,
): Promise<PqSignerRef> => {
  const { derive } = pqDerivation(kms, base.networkId);
  const publicKey = await derive(base.mnemonic, upgrade.scheme, base.accountIndex);
  return { mode: upgrade.mode, origin: "upgraded", publicKey, scheme: upgrade.scheme };
};
