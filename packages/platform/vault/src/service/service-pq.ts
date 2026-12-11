/**
 * Post-quantum vault operations (issue 1140): preparing a protected account's
 * post-quantum signer, recording it once the chain confirms it, and signing
 * account transactions with it.
 *
 * Background-only, like every vault method. Keys never leave Krusty: the vault
 * hands Krusty the stored phrase and the account's ladder index, and gets back
 * public keys and signatures. Only this wallet's own OpenZeppelin accounts on
 * its own ladder (address index 0) can be protected, and only when the stored
 * phrase, with no BIP-39 passphrase, re-derives the account's stored Stark key
 * — otherwise the post-quantum key could not be re-derived on recovery, so the
 * operation is refused before anything is signed.
 */
import { RefusedBeforeWrite, WalletError } from "@bramble/core/errors";
import { pqAccountDeployment, pqKeyProofHash } from "@bramble/starknet/post-quantum-account";
import { type AccountRef, NO_RECOVERY_PHRASE_REFUSAL } from "@bramble/wallet-model/accounts";
import { isStarkFieldElement, sameFelt } from "@bramble/wallet-model/networks";
import {
  composePqAccountSignature,
  isPqMode,
  isPqScheme,
  isPqSignerRef,
  PQ_MODE_HYBRID,
  type PqMode,
  pqAccountClassHash,
  samePqPublicKey,
} from "@bramble/wallet-model/post-quantum";
import type { EncryptedStore } from "../encrypted-store";
import type { KmsPort } from "../kms-port";
import type { Vault } from "../schema/schema";
import { isPqPendingActivation } from "../schema/schema-pq";
import { deriveNextFreeAccount, writeVault } from "./service-creation";
import { previewPqAccount } from "./service-pq-recovery";
import type { PqVaultMethods } from "./service-pq-types";

/** Refusal when an account cannot carry quantum protection. */
const PQ_UNAVAILABLE = "Quantum protection isn't available for this account";
/** Refusal for a bare `[r, s]` on a protected account or one turning on. */
export const PQ_STARK_ONLY_REFUSAL = "This action isn't available with quantum protection.";

// Compare-and-set on the pending turn-on (issue 1140). With `pendingHash`,
// exactly that turn-on must still be pending: a settlement whose turn-on was
// already settled (absent) or replaced (another hash) is stale and must not
// overwrite what the vault holds now. Without it, any pending turn-on blocks.
const isStaleRecord = (
  current: { readonly transactionHash: string } | undefined,
  pendingHash: string | undefined,
): boolean =>
  pendingHash === undefined
    ? current !== undefined
    : current === undefined || !sameFelt(current.transactionHash, pendingHash);

type PqKms = Required<Pick<KmsPort, "derivePqPublicKey" | "signPqHash">> &
  Pick<KmsPort, "deriveStarknetKeypair" | "signStarkHash">;

const requirePqKms = (kms: KmsPort): PqKms => {
  if (kms.derivePqPublicKey === undefined || kms.signPqHash === undefined) {
    throw new WalletError(PQ_UNAVAILABLE);
  }
  return kms as PqKms;
};

type Protectable = {
  readonly account: AccountRef;
  readonly index: number;
  readonly mnemonic: string;
};

// The account, its ladder index and phrase, or a refusal. Checking that the
// phrase re-derives the stored Stark key rules out an account created under a
// BIP-39 passphrase, which the vault does not keep.
const protectable = async (
  kms: Pick<KmsPort, "deriveStarknetKeypair">,
  vault: Vault,
  accountId: string,
): Promise<Protectable> => {
  const account = vault.accounts.find((entry) => entry.id === accountId);
  if (
    account?.accountContractType !== "openzeppelin" ||
    account.derivation.kind !== "starknet-bip44" ||
    account.derivation.addressIndex !== 0
  ) {
    throw new WalletError(PQ_UNAVAILABLE);
  }
  const { seedId, accountIndex } = account.derivation;
  const mnemonic =
    seedId === undefined
      ? vault.mnemonic
      : (vault.importedSeeds.find((seed) => seed.id === seedId)?.mnemonic ?? null);
  if (mnemonic === null) {
    throw new WalletError(PQ_UNAVAILABLE);
  }
  const stark = await kms.deriveStarknetKeypair(mnemonic, 0, accountIndex);
  if (!sameFelt(stark.publicKeyX, account.publicKeyX)) {
    throw new WalletError(PQ_UNAVAILABLE);
  }
  return { account, index: accountIndex, mnemonic };
};

/** Builds the post-quantum vault methods over the service's own primitives. */
export const vaultPqMethods = (deps: {
  readonly encryptedStore: EncryptedStore;
  readonly kms: KmsPort;
  readonly readVault: (vaultPassphrase: string) => Promise<Vault>;
  /** Unserialized read, for use inside {@link serialized} (a queued read there would deadlock). */
  readonly readVaultSnapshot: (vaultPassphrase: string) => Promise<Vault>;
  readonly serialized: <T>(run: () => Promise<T>) => Promise<T>;
}): PqVaultMethods => ({
  createPqAccount: (input) =>
    deps.serialized(async () => {
      const kms = requirePqKms(deps.kms);
      const pqClass = pqAccountClassHash(input.networkId);
      if (!isPqScheme(input.scheme) || pqClass === null) {
        throw new RefusedBeforeWrite(PQ_UNAVAILABLE);
      }
      const vault = await deps.readVaultSnapshot(input.vaultPassphrase);
      if (!vault.mnemonic) throw new RefusedBeforeWrite(NO_RECOVERY_PHRASE_REFUSAL);
      const { account: base, privateKey } = await deriveNextFreeAccount(deps.kms, vault, {
        accountContractType: "openzeppelin",
        mnemonic: vault.mnemonic,
        networkId: input.networkId,
      });
      const index = base.derivation.accountIndex;
      const publicKey = await kms.derivePqPublicKey(vault.mnemonic, input.scheme, index);
      const deployment = pqAccountDeployment(
        base.publicKeyX,
        input.scheme,
        PQ_MODE_HYBRID,
        publicKey,
        pqClass,
      );
      const account = {
        ...base,
        address: deployment.contractAddress,
        classHash: deployment.classHash,
        id: `${input.networkId}:${deployment.contractAddress}`,
      };
      if (vault.accounts.some((stored) => sameFelt(stored.address, account.address))) {
        throw new RefusedBeforeWrite("Account already exists");
      }
      const signer = {
        mode: PQ_MODE_HYBRID,
        origin: "created",
        publicKey,
        scheme: input.scheme,
      } as const;
      await writeVault(
        deps.encryptedStore,
        {
          ...vault,
          accounts: [...vault.accounts, account],
          accountProvenance: { ...vault.accountProvenance, [account.id]: "created" },
          activeAccountId: account.id,
          pqSigners: { ...vault.pqSigners, [account.id]: signer },
          signingKeys: [...vault.signingKeys, { accountId: account.id, privateKey }],
        },
        input.vaultPassphrase,
      );
      return account;
    }),
  previewPqAccount: (input) => previewPqAccount(deps.kms, input),
  async preparePqSigner(input) {
    const kms = requirePqKms(deps.kms);
    if (!isPqScheme(input.scheme) || !isStarkFieldElement(input.chainId)) {
      throw new WalletError("Invalid quantum protection input");
    }
    const vault = await deps.readVault(input.vaultPassphrase);
    const { account, index, mnemonic } = await protectable(kms, vault, input.accountId);
    const publicKey = await kms.derivePqPublicKey(mnemonic, input.scheme, index);
    const proofHash = pqKeyProofHash(input.chainId, account.address, input.scheme, publicKey);
    const proof = await kms.signPqHash(mnemonic, input.scheme, index, proofHash);
    return { proof, publicKey };
  },
  async readPqSigners(vaultPassphrase) {
    return (await deps.readVault(vaultPassphrase)).pqSigners ?? {};
  },
  async readPqPending(vaultPassphrase) {
    return (await deps.readVault(vaultPassphrase)).pqPending ?? {};
  },
  async readPqState(input) {
    const vault = await deps.readVault(input.vaultPassphrase);
    const signer = vault.pqSigners?.[input.accountId];
    const pending = vault.pqPending?.[input.accountId];
    return {
      ...(signer === undefined ? {} : { signer }),
      ...(pending === undefined ? {} : { pending }),
    };
  },
  markPqPending: (input) =>
    deps.serialized(async () => {
      const kms = requirePqKms(deps.kms);
      if (!isPqPendingActivation(input.pending)) {
        throw new WalletError("Invalid quantum protection record");
      }
      const vault = await deps.readVaultSnapshot(input.vaultPassphrase);
      const { index, mnemonic } = await protectable(kms, vault, input.accountId);
      const derived = await kms.derivePqPublicKey(mnemonic, input.pending.scheme, index);
      if (!samePqPublicKey(derived, input.pending.publicKey)) {
        throw new WalletError("Quantum protection key does not match this account");
      }
      await writeVault(
        deps.encryptedStore,
        { ...vault, pqPending: { ...vault.pqPending, [input.accountId]: input.pending } },
        input.vaultPassphrase,
      );
    }),
  clearPqPending: (input) =>
    deps.serialized(async () => {
      const vault = await deps.readVaultSnapshot(input.vaultPassphrase);
      const pending = vault.pqPending?.[input.accountId];
      if (pending === undefined || !sameFelt(pending.transactionHash, input.transactionHash)) {
        return false;
      }
      const { [input.accountId]: _settled, ...rest } = vault.pqPending ?? {};
      await writeVault(deps.encryptedStore, { ...vault, pqPending: rest }, input.vaultPassphrase);
      return true;
    }),
  recordPqSigner: (input) =>
    deps.serialized(async () => {
      const kms = requirePqKms(deps.kms);
      if (!isPqSignerRef(input.signer)) {
        throw new WalletError("Invalid quantum protection record");
      }
      const vault = await deps.readVaultSnapshot(input.vaultPassphrase);
      if (isStaleRecord(vault.pqPending?.[input.accountId], input.pendingHash)) {
        return false;
      }
      const { index, mnemonic } = await protectable(kms, vault, input.accountId);
      const derived = await kms.derivePqPublicKey(mnemonic, input.signer.scheme, index);
      if (!samePqPublicKey(derived, input.signer.publicKey)) {
        throw new WalletError("Quantum protection key does not match this account");
      }
      const { [input.accountId]: _settled, ...pqPending } = vault.pqPending ?? {};
      await writeVault(
        deps.encryptedStore,
        {
          ...vault,
          pqPending,
          pqSigners: { ...vault.pqSigners, [input.accountId]: input.signer },
        },
        input.vaultPassphrase,
      );
      return true;
    }),
  async signAccountHash(input) {
    const kms = requirePqKms(deps.kms);
    if (!isStarkFieldElement(input.messageHash)) {
      throw new WalletError("Invalid message hash");
    }
    const vault = await deps.readVault(input.vaultPassphrase);
    const signer = vault.pqSigners?.[input.accountId];
    if (signer === undefined || !isPqMode(signer.mode)) {
      throw new WalletError("This account has no quantum protection");
    }
    const { index, mnemonic } = await protectable(kms, vault, input.accountId);
    const pq = await kms.signPqHash(mnemonic, signer.scheme, index, input.messageHash);
    const stark = await starkHalf(kms, vault, input.accountId, signer.mode, input.messageHash);
    return composePqAccountSignature(signer.scheme, signer.mode, stark, pq);
  },
});

const starkHalf = async (
  kms: PqKms,
  vault: Vault,
  accountId: string,
  mode: PqMode,
  messageHash: string,
): Promise<{ readonly r: string; readonly s: string } | null> => {
  if (mode !== PQ_MODE_HYBRID) {
    return null;
  }
  const signingKey = vault.signingKeys.find((key) => key.accountId === accountId);
  if (!signingKey) {
    throw new WalletError("Signing key unavailable");
  }
  return kms.signStarkHash(signingKey.privateKey, messageHash);
};
