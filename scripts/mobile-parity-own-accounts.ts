/**
 * Adding the wallet's own accounts after onboarding (wallet-core audit A15, "Find my other
 * accounts"), from the extension's own code, for the mobile core's `import_own_accounts` and the
 * scan's already-added rows. `extension-own-accounts.jsonl`, one object per line:
 *
 * - `before`: the vault the cases start from, written by the extension's vault service on the
 *   published parity phrase (schema 14): recovery restores OpenZeppelin index 0 on Mainnet,
 *   `addDerivedAccount` adds index 1 (`created`), `importRawKeyAccount` the phrase's own
 *   OpenZeppelin key at index 7 (`imported`), `importSeedAccounts` a second phrase's OpenZeppelin
 *   index 0 (`imported`, `importedSeeds`; mobile keeps it unoperated), and `addLedgerAccount` a
 *   Ledger record whose public key is the phrase's OpenZeppelin key at index 9. Index 0 is active.
 * - `import`: `wallet.importOwnAccounts` through the background's message handler
 *   (`handleImportOwnAccounts`, over the real vault service: the founding phrase, read inside the
 *   vault boundary), with three new accounts; `accounts` is the handler's answer and `after` the
 *   payload it wrote (every new account `imported`, the first active).
 * - `refusal`: the same request refused, as the handler answers it (`handler`) and as the vault
 *   service's `importSeedAccounts` refuses it on its own (`vault`, null where only the handler
 *   decides). Each leaves the vault as it was (checked here). An id the vault already holds,
 *   whatever kind of record holds it, is "Account already exists"; the second phrase's record is
 *   never reachable from the founding phrase, so it is not one of them.
 * - `row`: the find-accounts row of a candidate already in the wallet (`existingIds` is every
 *   `status.accounts` id, which is every vault account): `hint` is `candidateState(candidate,
 *   duplicate)`; `enabled` and `note` are this script's reading of `recovery-account-ui.ts`'s
 *   `checkbox.disabled = duplicate || !selectable(candidate)` and `candidate.privacyPool &&
 *   !duplicate`.
 *
 * `bun run mobile:parity` writes it; `bun run check` fails on drift. Every key is the published
 * parity phrase's or BIP-39's published reference phrase's; nothing here is a secret.
 */

import { createPreferencesStore } from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import { BRAAVOS_DEPLOYMENT_CLASS_HASH } from "@bramble/wallet-model/account-families";
import { ARGENT_ACCOUNT_CLASS_HASH } from "@bramble/wallet-model/accounts";
import {
  RECOVERY_SCAN_LIMITS,
  type RecoveryAccountCandidate,
  type RecoveryAccountSelection,
} from "@bramble/wallet-model/recovery";
import { createMessageHandler } from "../apps/extension/src/background/routing/messages";
import { createUnlockSession } from "../apps/extension/src/background/runtime/session";
import {
  candidateState,
  privacyPoolCopy,
  selectable,
} from "../packages/presentation/wallet-ui/src/sidepanel/journeys/onboarding/recovery-account-copy";
import {
  createWallet,
  extensionSender,
  testExtension,
} from "../tests/support/background-wallet-stub";
import { PARITY_MNEMONIC } from "./mobile-parity";
import {
  phraseAccount,
  sealPayload,
  VAULT_PARITY_PASSWORD,
  vaultService,
  writtenPayload,
} from "./mobile-parity-vault";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const OWN_ACCOUNTS_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-own-accounts.jsonl";

/** BIP-39's published reference phrase, imported as the wallet's second phrase. */
const SECOND_PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const NETWORK_ID = "SN_MAIN";
const vaultPassphrase = VAULT_PARITY_PASSWORD;

type Selection = RecoveryAccountSelection;
const oz = (accountIndex: number): Selection => ({
  accountContractType: "openzeppelin",
  accountIndex,
});
const readyArgent: Selection = {
  accountContractType: "argent",
  accountIndex: 0,
  derivation: "argentx-bip44",
};
const braavos: Selection = {
  accountContractType: "braavos",
  accountIndex: 1,
  classHash: BRAAVOS_DEPLOYMENT_CLASS_HASH,
};

const IMPORT: readonly Selection[] = [oz(2), readyArgent, braavos];

const REFUSALS: readonly (readonly [name: string, selections: readonly unknown[]])[] = [
  ["held phrase account", [oz(0)]],
  ["held created account", [oz(1)]],
  ["held imported key", [oz(7)]],
  ["held Ledger account", [oz(9)]],
  ["held beside a new one", [oz(3), oz(0)]],
  ["duplicate selection", [oz(3), oz(3)]],
  [
    "duplicate Argent spelled both ways",
    [readyArgent, { ...readyArgent, classHash: ARGENT_ACCOUNT_CLASS_HASH }],
  ],
  ["no selection", []],
  [
    "41 selections",
    Array.from({ length: RECOVERY_SCAN_LIMITS.maxSelections + 1 }, (_, index) => oz(index + 2)),
  ],
  ["Braavos without a class", [{ accountContractType: "braavos", accountIndex: 1 }]],
];

/** The `before` vault's payload, written by the extension's service. */
const beforePayload = async (): Promise<unknown> => {
  const store = createMemoryStore();
  const service = await vaultService(store);
  const [first] = await service.recoverAccounts({
    mnemonic: PARITY_MNEMONIC,
    networkId: NETWORK_ID,
    selections: [oz(0)],
    vaultPassphrase,
  });
  if (!first) throw new Error("recovery restored no account");
  await service.addDerivedAccount({
    accountContractType: "openzeppelin",
    networkId: NETWORK_ID,
    vaultPassphrase,
  });
  await service.importRawKeyAccount({
    accountContractType: "openzeppelin",
    networkId: NETWORK_ID,
    privateKey: (await phraseAccount(7)).privateKey,
    vaultPassphrase,
  });
  await service.importSeedAccounts({
    mnemonic: SECOND_PHRASE,
    networkId: NETWORK_ID,
    selections: [oz(0)],
    vaultPassphrase,
  });
  await service.addLedgerAccount({
    accountContractType: "openzeppelin",
    accountIndex: 0,
    networkId: NETWORK_ID,
    publicKeyX: (await phraseAccount(9)).account.publicKeyX,
    vaultPassphrase,
  });
  await service.setActiveAccount({ accountId: first.id, vaultPassphrase });
  return writtenPayload(store);
};

/** The background's handler over the real vault service holding `payload`, unlocked. */
const handlerOver = async (payload: unknown) => {
  const store = createMemoryStore();
  await sealPayload(payload, store);
  const service = await vaultService(store);
  const session = createUnlockSession();
  session.unlock(vaultPassphrase);
  const wallet = {
    ...createWallet(),
    previewAccount: service.previewAccount,
    previewPqAccount: service.previewPqAccount,
    importSeedAccounts: service.importSeedAccounts,
    readVault: service.readVault,
  };
  const handler = createMessageHandler(wallet, testExtension, {
    session,
    preferencesStore: createPreferencesStore({ store: createMemoryStore() }),
    // This parity world contains ordinary accounts with no in-place PQ upgrades.
    pqChain: async () => ({ status: "unprotected" }),
  });
  const send = (selections: readonly unknown[]) =>
    handler(
      { networkId: NETWORK_ID, selections, type: "wallet.importOwnAccounts" },
      extensionSender,
    );
  return { send, service, store };
};

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const refusalRows = async (before: unknown): Promise<object[]> => {
  const rows: object[] = [];
  for (const [name, selections] of REFUSALS) {
    const { send, service, store } = await handlerOver(before);
    const handler = await send(selections);
    if (!("error" in handler)) throw new Error(`${name}: the handler accepted it`);
    const vault = await service
      .importSeedAccounts({
        mnemonic: PARITY_MNEMONIC,
        networkId: NETWORK_ID,
        selections: selections as Selection[],
        vaultPassphrase,
      })
      .then(
        () => {
          throw new Error(`${name}: the vault service accepted it`);
        },
        (error: unknown) => message(error),
      );
    if (!same(await writtenPayload(store), before)) throw new Error(`${name}: the vault changed`);
    rows.push({ block: "refusal", handler, name, selections, vault });
  }
  // A wallet with no phrase (a Ledger-only vault): only the handler decides.
  const store = createMemoryStore();
  const service = await vaultService(store);
  await service.createLedgerVault({
    accountContractType: "openzeppelin",
    accountIndex: 0,
    networkId: NETWORK_ID,
    publicKeyX: (await phraseAccount(9)).account.publicKeyX,
    vaultPassphrase,
  });
  const ledgerOnly = await writtenPayload(store);
  const handler = await (await handlerOver(ledgerOnly)).send([oz(0)]);
  rows.push({
    block: "refusal",
    handler,
    name: "no phrase",
    payload: ledgerOnly,
    selections: [oz(0)],
    vault: null,
  });
  return rows;
};

const rowCases = async (): Promise<object[]> => {
  const { account } = await phraseAccount(0);
  const cases: readonly (readonly [string, RecoveryAccountCandidate])[] = [
    ["quiet", { account, deployed: false, funded: false } as RecoveryAccountCandidate],
    [
      "deployed, privacy elsewhere",
      {
        account,
        deployed: true,
        funded: false,
        privacyPool: "other-wallet",
      } as RecoveryAccountCandidate,
    ],
  ];
  return cases.flatMap(([name, candidate]) =>
    [false, true].map((duplicate) => ({
      block: "row",
      deployed: candidate.deployed,
      duplicate,
      enabled: !duplicate && selectable(candidate),
      funded: candidate.funded,
      hint: candidateState(candidate, duplicate),
      name,
      note: candidate.privacyPool && !duplicate ? privacyPoolCopy(candidate) : null,
    })),
  );
};

const computeRows = async (): Promise<readonly object[]> => {
  const before = await beforePayload();
  const { send, store } = await handlerOver(before);
  const answer = await send(IMPORT);
  if (!("accounts" in answer)) throw new Error(`the import was refused: ${JSON.stringify(answer)}`);
  return [
    { block: "before", mnemonic: PARITY_MNEMONIC, password: vaultPassphrase, payload: before },
    {
      accounts: answer["accounts"],
      after: await writtenPayload(store),
      block: "import",
      networkId: NETWORK_ID,
      selections: IMPORT,
    },
    ...(await refusalRows(before)),
    ...(await rowCases()),
  ];
};

/** The fixture text, one JSON object per line. */
export const renderOwnAccountsParity = async (): Promise<string> =>
  (await computeRows()).map((row) => `${JSON.stringify(row)}\n`).join("");
