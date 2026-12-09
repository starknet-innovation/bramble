/**
 * Recovery of created protected accounts (issue 1140): a selection carrying a
 * post-quantum coordinate restores the account at the address its creation key
 * commits to, with its signer recorded in the same write — on first-run
 * recovery and on a phrase import alike. The key is re-derived for the scheme
 * the chain reports, and a Krusty without post-quantum signers refuses before
 * any write rather than restoring an account that would sign Stark-only. An
 * own account upgraded in place keeps its plain address and gains the signer
 * the chain reports, re-derived here, in the same write.
 */
import { describe, expect, test } from "bun:test";
import { RefusedBeforeWrite } from "@bramble/core/errors";
import { createMemoryStore } from "@bramble/store/kv";
import { fakeKms, fakePqKms } from "@bramble/testkit/fake-kms";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import type { KmsPort } from "@bramble/vault/kms-port";
import { createWalletVaultService } from "@bramble/vault/service";

const passphrase = "correct horse battery staple";
const mnemonic = "habit hope tip crystal because grunt nation idea electric witness alert like";

const perIndex = (base: KmsPort): KmsPort => ({
  ...base,
  deriveStarknetKeypair: async (_mnemonic, _addressIndex, accountIndex) => ({
    privateKey: `0x${(0x123456 + accountIndex).toString(16)}`,
    publicKeyX: `0x${(0xabc0 + accountIndex).toString(16)}`,
    publicKeyY: "0xdef",
  }),
});

const service = (kms: KmsPort = perIndex(fakePqKms())) =>
  createWalletVaultService({
    encryptedStore: createEncryptedStore(createMemoryStore(), "bramble:vault"),
    kms,
    migrationStore: createEncryptedStore(createMemoryStore(), "bramble:migration"),
  });

// The account a wallet created at index 1, as discovery would find it.
const created = async (scheme: 1 | 2) => {
  const origin = service();
  await origin.createAccount({
    accountContractType: "openzeppelin",
    mnemonic,
    networkId: "SN_SEPOLIA",
    vaultPassphrase: passphrase,
  });
  const account = await origin.createPqAccount({
    networkId: "SN_SEPOLIA",
    scheme,
    vaultPassphrase: passphrase,
  });
  const signers = await origin.readPqSigners(passphrase);
  return { account, signer: signers[account.id] };
};

describe("recovering created protected accounts", () => {
  test("first-run recovery restores the account and its signer together", async () => {
    const { account, signer } = await created(1);
    const restored = service();
    const [first] = await restored.recoverAccounts({
      mnemonic,
      networkId: "SN_SEPOLIA",
      selections: [
        {
          accountContractType: "openzeppelin",
          accountIndex: 1,
          pq: { addressScheme: 1, mode: 1, scheme: 1 },
        },
      ],
      vaultPassphrase: passphrase,
    });
    expect(first?.address).toBe(account.address);
    expect(first?.classHash).toBe(account.classHash);
    const signers = await restored.readPqSigners(passphrase);
    expect(signers[account.id]).toEqual(signer);
  });

  test("a rotated or post-quantum-only account keeps its address with the chain's signer", async () => {
    const { account } = await created(1);
    const restored = service();
    await restored.recoverAccounts({
      mnemonic,
      networkId: "SN_SEPOLIA",
      selections: [
        {
          accountContractType: "openzeppelin",
          accountIndex: 1,
          pq: { addressScheme: 1, mode: 2, scheme: 2 },
        },
      ],
      vaultPassphrase: passphrase,
    });
    const [stored] = (await restored.readVault(passphrase)).accounts;
    expect(stored?.address).toBe(account.address);
    const falconKey = await (fakePqKms().derivePqPublicKey?.(mnemonic, 2, 1) ?? []);
    expect((await restored.readPqSigners(passphrase))[account.id]).toEqual({
      mode: 2,
      origin: "created",
      publicKey: falconKey,
      scheme: 2,
    });
  });

  test("a phrase import into an existing wallet records the signer too", async () => {
    const { account, signer } = await created(2);
    const wallet = service();
    await wallet.createAccount({
      accountContractType: "openzeppelin",
      mnemonic: "legal winner thank year wave sausage worth useful legal winner thank yellow",
      networkId: "SN_SEPOLIA",
      vaultPassphrase: passphrase,
    });
    await wallet.importSeedAccounts({
      mnemonic,
      networkId: "SN_SEPOLIA",
      selections: [
        {
          accountContractType: "openzeppelin",
          accountIndex: 1,
          pq: { addressScheme: 2, mode: 1, scheme: 2 },
        },
      ],
      vaultPassphrase: passphrase,
    });
    const vault = await wallet.readVault(passphrase);
    const imported = vault.accounts.find((entry) => entry.address === account.address);
    expect(imported).toBeDefined();
    expect(vault.pqSigners?.[imported?.id ?? ""]).toMatchObject({
      publicKey: signer?.publicKey,
      scheme: 2,
    });
  });

  test("without post-quantum signers in Krusty the restore is refused before any write", async () => {
    const restored = service(perIndex(fakeKms()));
    await expect(
      restored.recoverAccounts({
        mnemonic,
        networkId: "SN_SEPOLIA",
        selections: [
          {
            accountContractType: "openzeppelin",
            accountIndex: 1,
            pq: { addressScheme: 1, mode: 1, scheme: 1 },
          },
        ],
        vaultPassphrase: passphrase,
      }),
    ).rejects.toBeInstanceOf(RefusedBeforeWrite);
    expect((await restored.readVault(passphrase).catch(() => null))?.accounts ?? []).toEqual([]);
  });

  test("the plain and the protected account of one index restore side by side", async () => {
    const { account } = await created(1);
    const restored = service();
    const accounts = await restored.recoverAccounts({
      mnemonic,
      networkId: "SN_SEPOLIA",
      selections: [
        { accountContractType: "openzeppelin", accountIndex: 1 },
        {
          accountContractType: "openzeppelin",
          accountIndex: 1,
          pq: { addressScheme: 1, mode: 1, scheme: 1 },
        },
      ],
      vaultPassphrase: passphrase,
    });
    expect(accounts.map((entry) => entry.address)).toContain(account.address);
    expect(new Set(accounts.map((entry) => entry.address)).size).toBe(2);
    expect(Object.keys(await restored.readPqSigners(passphrase))).toEqual([account.id]);
  });

  test("previewPqAccount returns the created account's address and key", async () => {
    const { account, signer } = await created(2);
    const preview = await service().previewPqAccount({
      accountIndex: 1,
      mnemonic,
      networkId: "SN_SEPOLIA",
      scheme: 2,
    });
    expect(preview.account.address).toBe(account.address);
    expect(preview.publicKey).toEqual(signer?.publicKey ?? []);
  });

  test("recovers both Sepolia class generations at the same Falcon coordinate", async () => {
    const wallet = service();
    const base = { accountIndex: 1, mnemonic, networkId: "SN_SEPOLIA", scheme: 2 } as const;
    const current = await wallet.previewPqAccount(base);
    const previous = await wallet.previewPqAccount({ ...base, legacySepolia: true });
    expect(previous.account.address).not.toBe(current.account.address);
    const pq = { addressScheme: 2, mode: 1, scheme: 2 } as const;
    const pick = { accountContractType: "openzeppelin", accountIndex: 1, pq } as const;
    const recovered = await wallet.recoverAccounts({
      mnemonic,
      networkId: "SN_SEPOLIA",
      vaultPassphrase: passphrase,
      selections: [pick, { ...pick, pq: { ...pq, legacySepolia: true } }],
    });
    expect(recovered.map((account) => account.address).sort()).toEqual(
      [current.account.address, previous.account.address].sort(),
    );
  });

  test("an own account upgraded in place restores at its address with its signer", async () => {
    const restored = service();
    const [first] = await restored.recoverAccounts({
      mnemonic,
      networkId: "SN_SEPOLIA",
      selections: [
        {
          accountContractType: "openzeppelin",
          accountIndex: 1,
          pqUpgraded: { mode: 1, scheme: 2 },
        },
      ],
      vaultPassphrase: passphrase,
    });
    const plain = await service().previewAccount({
      accountContractType: "openzeppelin",
      accountIndex: 1,
      mnemonic,
      networkId: "SN_SEPOLIA",
    });
    expect(first?.address).toBe(plain.address);
    const preview = await service().previewPqAccount({
      accountIndex: 1,
      mnemonic,
      networkId: "SN_SEPOLIA",
      scheme: 2,
    });
    const signers = await restored.readPqSigners(passphrase);
    expect(signers[first?.id ?? ""]).toEqual({
      mode: 1,
      origin: "upgraded",
      publicKey: preview.publicKey,
      scheme: 2,
    });
  });

  test("an upgraded pick is refused before any write when Krusty has no post-quantum signer", async () => {
    const restored = service(perIndex(fakeKms()));
    await expect(
      restored.recoverAccounts({
        mnemonic,
        networkId: "SN_SEPOLIA",
        selections: [
          {
            accountContractType: "openzeppelin",
            accountIndex: 1,
            pqUpgraded: { mode: 1, scheme: 1 },
          },
        ],
        vaultPassphrase: passphrase,
      }),
    ).rejects.toBeInstanceOf(RefusedBeforeWrite);
    expect((await restored.readVault(passphrase).catch(() => null))?.accounts ?? []).toEqual([]);
  });
});
