/**
 * New protected accounts (issue 1140): `createPqAccount` takes the next free
 * index of the stored phrase, gives the account the post-quantum class's
 * address (which commits to the key), records its signer at once and makes it
 * active. It is refused before any write where the network has no
 * post-quantum class or Krusty has no post-quantum signers, and a later plain
 * account never reuses its index.
 */
import { describe, expect, test } from "bun:test";
import { pqAccountDeployment } from "@bramble/starknet/post-quantum-account";
import { createMemoryStore } from "@bramble/store/kv";
import { fakeKms, fakePqKms } from "@bramble/testkit/fake-kms";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import type { KmsPort } from "@bramble/vault/kms-port";
import { createWalletVaultService } from "@bramble/vault/service";
import { pqAccountClassHash } from "@bramble/wallet-model/post-quantum";

const passphrase = "correct horse battery staple";
const mnemonic = "habit hope tip crystal because grunt nation idea electric witness alert like";

// One Stark key per ladder index, so the next-free-index walk sees distinct accounts.
const perIndex = (base: KmsPort): KmsPort => ({
  ...base,
  deriveStarknetKeypair: async (_mnemonic, _addressIndex, accountIndex) => ({
    privateKey: `0x${(0x123456 + accountIndex).toString(16)}`,
    publicKeyX: `0x${(0xabc0 + accountIndex).toString(16)}`,
    publicKeyY: "0xdef",
  }),
});

const setup = async (kms: KmsPort = perIndex(fakePqKms())) => {
  const service = createWalletVaultService({
    encryptedStore: createEncryptedStore(createMemoryStore(), "bramble:vault"),
    kms,
    migrationStore: createEncryptedStore(createMemoryStore(), "bramble:migration"),
  });
  await service.createAccount({
    accountContractType: "openzeppelin",
    mnemonic,
    networkId: "SN_SEPOLIA",
    vaultPassphrase: passphrase,
  });
  return service;
};

describe("createPqAccount", () => {
  test("adds an active protected account at the post-quantum class's address", async () => {
    const service = await setup();
    const account = await service.createPqAccount({
      networkId: "SN_SEPOLIA",
      scheme: 2,
      vaultPassphrase: passphrase,
    });
    const pqClass = pqAccountClassHash("SN_SEPOLIA") as string;
    const publicKey = await (fakePqKms().derivePqPublicKey?.(mnemonic, 2, 1) ?? []);
    const expected = pqAccountDeployment(account.publicKeyX, 2, 1, publicKey, pqClass);
    expect(account.address).toBe(expected.contractAddress);
    expect(account.classHash).toBe(expected.classHash);
    expect(account.id).toBe(`SN_SEPOLIA:${expected.contractAddress}`);
    expect(account.derivation).toMatchObject({ accountIndex: 1, kind: "starknet-bip44" });

    const vault = await service.readVault(passphrase);
    expect(vault.activeAccountId).toBe(account.id);
    expect(vault.pqSigners?.[account.id]).toEqual({
      mode: 1,
      origin: "created",
      publicKey,
      scheme: 2,
    });
    const signature = await service.signAccountHash({
      accountId: account.id,
      messageHash: "0x1234",
      vaultPassphrase: passphrase,
    });
    expect(signature.slice(0, 2)).toEqual(["1", "2"]);
  });

  test("a later plain account takes the next index, never the protected one's", async () => {
    const service = await setup();
    const protectedAccount = await service.createPqAccount({
      networkId: "SN_SEPOLIA",
      scheme: 1,
      vaultPassphrase: passphrase,
    });
    const plain = await service.addDerivedAccount({
      accountContractType: "openzeppelin",
      networkId: "SN_SEPOLIA",
      vaultPassphrase: passphrase,
    });
    expect(plain.derivation.accountIndex).toBe(protectedAccount.derivation.accountIndex + 1);
  });

  test("is refused before any write without a post-quantum class or signer", async () => {
    for (const [kms, networkId] of [
      [perIndex(fakePqKms()), "SN_DEVNET"],
      [perIndex(fakeKms()), "SN_SEPOLIA"],
    ] as const) {
      const service = await setup(kms);
      const before = await service.readVault(passphrase);
      await expect(
        service.createPqAccount({ networkId, scheme: 1, vaultPassphrase: passphrase }),
      ).rejects.toThrow("Quantum protection isn't available for this account");
      expect(await service.readVault(passphrase)).toEqual(before);
    }
  });
});
