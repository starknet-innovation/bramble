/**
 * `wallet.quantumCreate` (issue 1140): a new protected account at the stored
 * phrase's next free index, guarded like `wallet.addAccount`. A network with
 * no post-quantum class is refused before any write, so the session stays
 * unlocked and the network and vault are unchanged; a malformed request is
 * refused before the vault is touched.
 */
import { describe, expect, test } from "bun:test";
import { createPreferencesStore } from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import { fakePqKms } from "@bramble/testkit/fake-kms";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import type { KmsPort } from "@bramble/vault/kms-port";
import type { Vault } from "@bramble/vault/schema";
import { createWalletVaultService } from "@bramble/vault/service";
import { pqAccountClassHash } from "@bramble/wallet-model/post-quantum";
import { createMessageHandler } from "../../../apps/extension/src/background/routing/messages";
import type { RuntimeSender } from "../../../apps/extension/src/background/routing/senders";
import { createUnlockSession } from "../../../apps/extension/src/background/runtime/session";
import { testExtension } from "../../support/background-wallet-stub";

const vaultPassphrase = "correct horse battery staple";
const mnemonic = "habit hope tip crystal because grunt nation idea electric witness alert like";
const sender: RuntimeSender = {
  id: "extension-id",
  url: "chrome-extension://extension-id/sidepanel.html",
};

// One Stark key per ladder index, so the next-free-index walk sees distinct accounts.
const kms: KmsPort = {
  ...fakePqKms(),
  deriveStarknetKeypair: async (_mnemonic, _addressIndex, accountIndex) => ({
    privateKey: `0x${(0x123456 + accountIndex).toString(16)}`,
    publicKeyX: `0x${(0xabc0 + accountIndex).toString(16)}`,
    publicKeyY: "0xdef",
  }),
};

const setup = async () => {
  const local = createMemoryStore();
  const encryptedStore = createEncryptedStore(local, "bramble:vault");
  const wallet = createWalletVaultService({
    encryptedStore,
    kms,
    migrationStore: createEncryptedStore(local, "bramble:vault-migration"),
  });
  await wallet.createAccount({
    accountContractType: "openzeppelin",
    mnemonic,
    networkId: "SN_SEPOLIA",
    vaultPassphrase,
  });
  const preferencesStore = createPreferencesStore({ store: createMemoryStore() });
  await preferencesStore.setActiveNetwork("SN_SEPOLIA");
  const session = createUnlockSession();
  session.unlock(vaultPassphrase);
  const handler = createMessageHandler(wallet, testExtension, { preferencesStore, session });
  return { encryptedStore, handler, preferencesStore, session };
};

describe("wallet.quantumCreate", () => {
  test("adds an active protected account on a network with the post-quantum class", async () => {
    const { encryptedStore, handler, session } = await setup();
    const response = (await handler(
      { networkId: "SN_SEPOLIA", scheme: 1, type: "wallet.quantumCreate" },
      sender,
    )) as { account: { classHash: string; id: string }; ok: true };
    expect(response.ok).toBe(true);
    expect(response.account.classHash).toBe(pqAccountClassHash("SN_SEPOLIA") as string);
    const vault = (await encryptedStore.read(vaultPassphrase)) as Vault;
    expect(vault.activeAccountId).toBe(response.account.id);
    expect(vault.pqSigners?.[response.account.id]?.origin).toBe("created");
    expect(session.peekPassphrase()).toBe(vaultPassphrase);
  });

  test("creates a hybrid Falcon account on mainnet with its declared class", async () => {
    const { encryptedStore, handler } = await setup();
    const response = await handler(
      { networkId: "SN_MAIN", scheme: 2, type: "wallet.quantumCreate" },
      sender,
    );
    expect(response).toMatchObject({
      ok: true,
      account: { networkId: "SN_MAIN", classHash: pqAccountClassHash("SN_MAIN") },
    });
    const vault = (await encryptedStore.read(vaultPassphrase)) as Vault;
    expect(vault.pqSigners?.[vault.activeAccountId ?? ""]).toMatchObject({ scheme: 2, mode: 1 });
  });

  test("Devnet has no declared class and is refused before any write", async () => {
    const { encryptedStore, handler, preferencesStore, session } = await setup();
    const before = await encryptedStore.read(vaultPassphrase);
    expect(
      await handler({ networkId: "SN_DEVNET", scheme: 2, type: "wallet.quantumCreate" }, sender),
    ).toEqual({ error: "Quantum protection isn't available for this account" });
    expect(await encryptedStore.read(vaultPassphrase)).toEqual(before);
    expect(session.peekPassphrase()).toBe(vaultPassphrase);
    expect((await preferencesStore.read()).activeNetworkId).toBe("SN_SEPOLIA");
  });

  test("refuses a malformed request before touching the vault", async () => {
    const { handler } = await setup();
    for (const message of [
      { networkId: "SN_SEPOLIA", scheme: 3, type: "wallet.quantumCreate" },
      { networkId: "SN_SEPOLIA", type: "wallet.quantumCreate" },
      { extra: 1, networkId: "SN_SEPOLIA", scheme: 1, type: "wallet.quantumCreate" },
    ]) {
      expect(await handler(message, sender)).toEqual({ error: "invalid quantum create request" });
    }
  });
});
