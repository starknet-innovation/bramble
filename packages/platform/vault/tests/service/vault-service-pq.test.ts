/**
 * Post-quantum vault operations (issue 1140).
 *
 * Preparing a signer writes nothing and signs the proof for the chain asked;
 * a signer is recorded only when it re-derives from the account's phrase; a
 * protected account signs `[1, scheme, (r, s)?, ...pq]`; and every operation
 * fails closed when Krusty has no post-quantum signers or the account cannot
 * be protected.
 */
import { describe, expect, test } from "bun:test";
import { pqKeyProofHash } from "@bramble/starknet/post-quantum-account";
import { createMemoryStore } from "@bramble/store/kv";
import { fakeKms, fakePqKms } from "@bramble/testkit/fake-kms";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import type { KmsPort } from "@bramble/vault/kms-port";
import { createWalletVaultService, PQ_STARK_ONLY_REFUSAL } from "@bramble/vault/service";

const passphrase = "correct horse battery staple";
const mnemonic = "habit hope tip crystal because grunt nation idea electric witness alert like";
const SEPOLIA = "0x534e5f5345504f4c4941";

const setup = async (kms: KmsPort = fakePqKms()) => {
  const service = createWalletVaultService({
    encryptedStore: createEncryptedStore(createMemoryStore(), "bramble:vault"),
    kms,
    migrationStore: createEncryptedStore(createMemoryStore(), "bramble:migration"),
  });
  const account = await service.createAccount({
    accountContractType: "openzeppelin",
    mnemonic,
    vaultPassphrase: passphrase,
  });
  return { account, service };
};

describe("preparePqSigner", () => {
  test("derives the key and signs the proof for this chain and account, writing nothing", async () => {
    const { account, service } = await setup();
    const before = await service.readVault(passphrase);
    const prepared = await service.preparePqSigner({
      accountId: account.id,
      chainId: SEPOLIA,
      scheme: 1,
      vaultPassphrase: passphrase,
    });
    expect(prepared.publicKey).toEqual(["0x101", "0x102"]);
    expect(prepared.proof).toHaveLength(491);
    expect(prepared.proof[0]).toBe(pqKeyProofHash(SEPOLIA, account.address, 1, prepared.publicKey));
    expect(await service.readVault(passphrase)).toEqual(before);
  });

  test("fails closed when Krusty has no post-quantum signers", async () => {
    const { account, service } = await setup(fakeKms());
    await expect(
      service.preparePqSigner({
        accountId: account.id,
        chainId: SEPOLIA,
        scheme: 1,
        vaultPassphrase: passphrase,
      }),
    ).rejects.toThrow("Quantum protection isn't available for this account");
  });

  test("refuses an account whose phrase no longer re-derives its Stark key", async () => {
    const kms = {
      ...fakePqKms(),
      deriveStarknetKeypair: async () => ({
        privateKey: "0x123456",
        publicKeyX: "0xabc",
        publicKeyY: "0xdef",
      }),
    };
    const { account, service } = await setup(kms);
    kms.deriveStarknetKeypair = async () => ({
      privateKey: "0x654321",
      publicKeyX: "0xfff",
      publicKeyY: "0xdef",
    });
    await expect(
      service.preparePqSigner({
        accountId: account.id,
        chainId: SEPOLIA,
        scheme: 2,
        vaultPassphrase: passphrase,
      }),
    ).rejects.toThrow("Quantum protection isn't available for this account");
  });
});

describe("recordPqSigner and signAccountHash", () => {
  test("a recorded hybrid signer signs [1, scheme, r, s, ...pq]", async () => {
    const { account, service } = await setup();
    await expect(
      service.signAccountHash({
        accountId: account.id,
        messageHash: "0x77",
        vaultPassphrase: passphrase,
      }),
    ).rejects.toThrow("This account has no quantum protection");
    await service.recordPqSigner({
      accountId: account.id,
      signer: { mode: 1, origin: "upgraded", publicKey: ["0x101", "0x102"], scheme: 1 },
      vaultPassphrase: passphrase,
    });
    expect((await service.readPqSigners(passphrase))[account.id]?.scheme).toBe(1);
    const signature = await service.signAccountHash({
      accountId: account.id,
      messageHash: "0x77",
      vaultPassphrase: passphrase,
    });
    expect(signature.slice(0, 5)).toEqual(["1", "1", "0x1", "0x2", "0x77"]);
    expect(signature).toHaveLength(495);
  });

  test("a post-quantum-only signer carries no Stark half", async () => {
    const { account, service } = await setup();
    const key = (
      await service.preparePqSigner({
        accountId: account.id,
        chainId: SEPOLIA,
        scheme: 2,
        vaultPassphrase: passphrase,
      })
    ).publicKey;
    await service.recordPqSigner({
      accountId: account.id,
      signer: { mode: 2, origin: "upgraded", publicKey: key, scheme: 2 },
      vaultPassphrase: passphrase,
    });
    const signature = await service.signAccountHash({
      accountId: account.id,
      messageHash: "0x77",
      vaultPassphrase: passphrase,
    });
    expect(signature.slice(0, 3)).toEqual(["1", "2", "0x77"]);
    expect(signature).toHaveLength(62);
  });

  test("refuses to record a key this account's phrase does not derive", async () => {
    const { account, service } = await setup();
    await expect(
      service.recordPqSigner({
        accountId: account.id,
        signer: { mode: 1, origin: "upgraded", publicKey: ["0x9", "0x9"], scheme: 1 },
        vaultPassphrase: passphrase,
      }),
    ).rejects.toThrow("Quantum protection key does not match this account");
    expect(await service.readPqSigners(passphrase)).toEqual({});
  });
});

describe("pending turn-ons", () => {
  const pending = (publicKey: readonly string[], transactionHash = "0x77") => ({
    mode: 1 as const,
    publicKey,
    scheme: 1 as const,
    since: 1_000,
    transactionHash,
  });

  test("marks only this phrase's key, and recording the signer settles it", async () => {
    const { account, service } = await setup();
    await expect(
      service.markPqPending({
        accountId: account.id,
        pending: pending(["0xff", "0xfe"]),
        vaultPassphrase: passphrase,
      }),
    ).rejects.toThrow("does not match");
    expect(await service.readPqPending(passphrase)).toEqual({});
    await service.markPqPending({
      accountId: account.id,
      pending: pending(["0x101", "0x102"]),
      vaultPassphrase: passphrase,
    });
    expect((await service.readPqPending(passphrase))[account.id]?.transactionHash).toBe("0x77");
    const signer = {
      mode: 1,
      origin: "upgraded",
      publicKey: ["0x101", "0x102"],
      scheme: 1,
    } as const;
    // Compare-and-set: a read taken for another turn-on never settles this one.
    expect(
      await service.recordPqSigner({ accountId: account.id, signer, vaultPassphrase: passphrase }),
    ).toBe(false);
    expect(
      await service.recordPqSigner({
        accountId: account.id,
        pendingHash: "0x99",
        signer,
        vaultPassphrase: passphrase,
      }),
    ).toBe(false);
    expect(await service.readPqSigners(passphrase)).toEqual({});
    expect(
      await service.recordPqSigner({
        accountId: account.id,
        pendingHash: "0x77",
        signer,
        vaultPassphrase: passphrase,
      }),
    ).toBe(true);
    expect(await service.readPqPending(passphrase)).toEqual({});
    expect(
      await service.readPqState({ accountId: account.id, vaultPassphrase: passphrase }),
    ).toEqual({ signer });
  });

  test("a settlement whose turn-on is no longer pending never overwrites the signer", async () => {
    const { account, service } = await setup();
    const signerA = {
      mode: 1,
      origin: "upgraded",
      publicKey: ["0x101", "0x102"],
      scheme: 1,
    } as const;
    const signerB = {
      mode: 2,
      origin: "upgraded",
      publicKey: ["0x101", "0x102"],
      scheme: 1,
    } as const;
    await service.markPqPending({
      accountId: account.id,
      pending: pending(["0x101", "0x102"]),
      vaultPassphrase: passphrase,
    });
    // Settlement A read the chain for 0x77; before it writes, 0x77 is settled
    // elsewhere and a newer signer B is recorded.
    expect(
      await service.clearPqPending({
        accountId: account.id,
        transactionHash: "0x77",
        vaultPassphrase: passphrase,
      }),
    ).toBe(true);
    expect(
      await service.recordPqSigner({
        accountId: account.id,
        signer: signerB,
        vaultPassphrase: passphrase,
      }),
    ).toBe(true);
    // The delayed settlement A now arrives: its turn-on is gone, so it is stale.
    expect(
      await service.recordPqSigner({
        accountId: account.id,
        pendingHash: "0x77",
        signer: signerA,
        vaultPassphrase: passphrase,
      }),
    ).toBe(false);
    expect((await service.readPqSigners(passphrase))[account.id]).toEqual(signerB);
  });

  test("a bare Stark signature is refused for an account turning on or protected", async () => {
    const { account, service } = await setup();
    const hash = "0x1234";
    await service.signHash({
      accountId: account.id,
      messageHash: hash,
      vaultPassphrase: passphrase,
    });
    await service.markPqPending({
      accountId: account.id,
      pending: pending(["0x101", "0x102"]),
      vaultPassphrase: passphrase,
    });
    await expect(
      service.signHash({ accountId: account.id, messageHash: hash, vaultPassphrase: passphrase }),
    ).rejects.toThrow(PQ_STARK_ONLY_REFUSAL);
    await service.recordPqSigner({
      accountId: account.id,
      pendingHash: "0x77",
      signer: { mode: 1, origin: "upgraded", publicKey: ["0x101", "0x102"], scheme: 1 },
      vaultPassphrase: passphrase,
    });
    await expect(
      service.signHash({ accountId: account.id, messageHash: hash, vaultPassphrase: passphrase }),
    ).rejects.toThrow(PQ_STARK_ONLY_REFUSAL);
  });

  test("clearing drops only the record for that exact transaction", async () => {
    const { account, service } = await setup();
    await service.markPqPending({
      accountId: account.id,
      pending: pending(["0x101", "0x102"], "0x88"),
      vaultPassphrase: passphrase,
    });
    expect(
      await service.clearPqPending({
        accountId: account.id,
        transactionHash: "0x77",
        vaultPassphrase: passphrase,
      }),
    ).toBe(false);
    expect((await service.readPqPending(passphrase))[account.id]).toBeDefined();
    expect(
      await service.clearPqPending({
        accountId: account.id,
        transactionHash: "0x88",
        vaultPassphrase: passphrase,
      }),
    ).toBe(true);
    expect(await service.readPqPending(passphrase)).toEqual({});
  });
});
