/**
 * The handler blocks, through the background's message handler over the real vault service on
 * the parity phrase (`previewAccount` derives every key) with a stubbed chain:
 *
 * - `find`: `wallet.findOwnAccountByAddress` (Settings; first run's
 *   `findRecoveryAccountByAddress` runs the same `findAccountByAddress` over the typed phrase):
 *   the answer, with the row's `candidateState` and `candidateTitle`;
 * - `write`: `wallet.importOwnAccounts` and first run's `wallet.recoverAccounts` with picks found
 *   by address, re-proved before the write (`verifyAddressSelections`): the answer and the vault
 *   written, or the refusal with the vault unchanged; and the network switch's projection of an
 *   address-picked record (`ensureNetworkAccount`).
 *
 * The owner reader answers per address and source; the advisory signer probes and the privacy
 * pool are stubbed (`restriction`, `poolKey`), so a row's restriction and note are the stub's.
 */
import { createPreferencesStore } from "@bramble/settings/preferences";
import type { AccountOwnerReading } from "@bramble/starknet/rpc";
import { createMemoryStore, type KeyValueStore } from "@bramble/store/kv";
import { BRAAVOS_DEPLOYMENT_CLASS_HASH } from "@bramble/wallet-model/account-families";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import type { RecoveryAccountCandidate } from "@bramble/wallet-model/recovery";
import { createMessageHandler } from "../../apps/extension/src/background/routing/messages";
import { defaultRuntimeRpc } from "../../apps/extension/src/background/runtime/runtime-rpc";
import { createUnlockSession } from "../../apps/extension/src/background/runtime/session";
import {
  candidateState,
  candidateTitle,
} from "../../packages/presentation/wallet-ui/src/sidepanel/journeys/onboarding/recovery-account-copy";
import {
  createWallet,
  extensionSender,
  testExtension,
} from "../../tests/support/background-wallet-stub";
import { PARITY_MNEMONIC } from "../mobile-parity";
import {
  sealPayload,
  VAULT_PARITY_PASSWORD,
  vaultService,
  writtenPayload,
} from "../mobile-parity-vault";

export type Chain = Readonly<Record<string, AccountOwnerReading | "fails">>;
type Options = {
  readonly chain: Chain;
  /** What the Foundation-direct node answers instead, per address. */
  readonly witness?: Chain;
  readonly restriction?: string;
  readonly poolKey?: string;
  readonly firstRun?: boolean;
};

const vaultPassphrase = VAULT_PARITY_PASSWORD;
const FOUNDATION = new Set(
  Object.values(STARKNET_NETWORKS).flatMap((network) =>
    network.rpcUrls.filter(
      (url) => url.includes(".nodes.starknet.org") && !url.includes("wallet."),
    ),
  ),
);

/** The handler over the vault in `store` (sealed from `payload` when given). */
export const handlerOver = async (store: KeyValueStore, options: Options) => {
  const service = await vaultService(store);
  const session = createUnlockSession();
  if (!options.firstRun) session.unlock(vaultPassphrase);
  const wallet = {
    ...createWallet({ hasVault: !options.firstRun }),
    importSeedAccounts: service.importSeedAccounts,
    previewAccount: service.previewAccount,
    previewPqAccount: service.previewPqAccount,
    previewStrk20ViewingPublicKey: service.previewStrk20ViewingPublicKey,
    readVault: service.readVault,
    recoverAccounts: service.recoverAccounts,
  };
  const runtimeRpc = {
    ...defaultRuntimeRpc,
    async getAccountOwner(input: {
      readonly accountAddress: string;
      readonly rpcUrls: readonly string[];
    }) {
      const witness = input.rpcUrls.length === 1 && FOUNDATION.has(input.rpcUrls[0] as string);
      const reading = ((witness ? options.witness : undefined) ?? options.chain)[
        input.accountAddress
      ] ?? { kind: "not-deployed" };
      if (reading === "fails") throw new Error("unreachable");
      return reading;
    },
    getArgentSigningRestriction: async () => (options.restriction ?? null) as never,
    getBraavosSigningRestriction: async () => (options.restriction ?? null) as never,
    getStrk20PublicKey: async () => options.poolKey ?? "0x0",
  };
  const handler = createMessageHandler(wallet, testExtension, {
    preferencesStore: createPreferencesStore({ store: createMemoryStore() }),
    // This parity world contains ordinary accounts with no in-place PQ upgrades.
    pqChain: async () => ({ status: "unprotected" }),
    runtimeRpc,
    session,
  });
  return { handler: (message: object) => handler(message, extensionSender), service };
};

/** A store holding `payload`, sealed as the extension seals it. */
export const storeHolding = async (payload: unknown): Promise<KeyValueStore> => {
  const store = createMemoryStore();
  await sealPayload(payload, store);
  return store;
};

/** The phrase's public key at one coordinate, as the lookup's preview derives it. */
export const phraseKey = async (
  accountContractType: "argent" | "braavos",
  derivation: "starknet-bip44" | "argentx-bip44" | undefined,
  accountIndex: number,
): Promise<string> => {
  const service = await vaultService(createMemoryStore());
  const account = await service.previewAccount({
    accountContractType,
    accountIndex,
    // Any Braavos class: the key does not depend on it.
    ...(accountContractType === "braavos" ? { classHash: BRAAVOS_DEPLOYMENT_CLASS_HASH } : {}),
    ...(derivation === undefined ? {} : { derivation }),
    mnemonic: PARITY_MNEMONIC,
    networkId: "SN_MAIN",
  });
  return account.publicKeyX;
};

/** The base vault: OpenZeppelin index 0 restored on Mainnet. */
export const baseVault = async (): Promise<unknown> => {
  const store = createMemoryStore();
  const service = await vaultService(store);
  await service.recoverAccounts({
    mnemonic: PARITY_MNEMONIC,
    networkId: "SN_MAIN",
    selections: [{ accountContractType: "openzeppelin", accountIndex: 0 }],
    vaultPassphrase,
  });
  return writtenPayload(store);
};

/** A found candidate's row wording. */
export const rowOf = (candidate: RecoveryAccountCandidate) => ({
  hint: candidateState(candidate, false),
  title: candidateTitle(candidate),
});

export { vaultPassphrase, writtenPayload };
