/** The `find` and `write` blocks (see `flows.ts`). */
import type { AccountOwnerReading } from "@bramble/starknet/rpc";
import { createMemoryStore } from "@bramble/store/kv";
import {
  ARGENT_ACCOUNT_CLASS_HASH,
  BRAAVOS_BASE_CLASS_HASH,
  BRAAVOS_DEPLOYMENT_CLASS_HASH,
} from "@bramble/wallet-model/account-families";
import {
  RECOVERY_SCAN_LIMITS,
  type RecoveryAccountCandidate,
} from "@bramble/wallet-model/recovery";
import { PARITY_MNEMONIC } from "../mobile-parity";
import {
  baseVault,
  type Chain,
  handlerOver,
  phraseKey,
  rowOf,
  storeHolding,
  vaultPassphrase,
  writtenPayload,
} from "./flows";
import { ARGENT_031, BRAAVOS_CURRENT, OWNER_KEY, PASTED, PASTED_TWO } from "./shared";

const owner = (
  family: "argent" | "braavos",
  classHash: string,
  ownerPublicKey: string,
): AccountOwnerReading => ({ classHash, family, kind: "owner", ownerPublicKey });

// Pasted addresses for each find case. Made up.
const at = (n: number): string => `0x7e57ad0e55a11ce${n.toString(16).padStart(47, "0")}`;

type FindCase = {
  readonly name: string;
  readonly address: string;
  readonly reading?: AccountOwnerReading;
  readonly restriction?: string;
  readonly poolKey?: string;
};

const findCases = async (): Promise<readonly FindCase[]> => [
  {
    address: at(1),
    name: "argent on this wallet's ladder",
    reading: owner(
      "argent",
      ARGENT_ACCOUNT_CLASS_HASH,
      await phraseKey("argent", "starknet-bip44", 2),
    ),
  },
  {
    address: at(2),
    name: "argent 0.3.1 on Ready's ladder",
    reading: owner("argent", ARGENT_031, await phraseKey("argent", "argentx-bip44", 3)),
  },
  {
    address: at(3),
    name: "braavos running its current implementation",
    reading: owner("braavos", BRAAVOS_CURRENT, await phraseKey("braavos", undefined, 1)),
  },
  {
    address: at(4),
    name: "braavos running 1.0.0",
    reading: owner(
      "braavos",
      BRAAVOS_DEPLOYMENT_CLASS_HASH,
      await phraseKey("braavos", undefined, 0),
    ),
  },
  {
    address: at(5),
    name: "a key past the scan's bound",
    reading: owner(
      "argent",
      ARGENT_ACCOUNT_CLASS_HASH,
      await phraseKey("argent", "starknet-bip44", RECOVERY_SCAN_LIMITS.maxScannedIndexes),
    ),
  },
  {
    address: at(6),
    name: "the last index the scan reaches",
    reading: owner(
      "argent",
      ARGENT_ACCOUNT_CLASS_HASH,
      await phraseKey("argent", "argentx-bip44", RECOVERY_SCAN_LIMITS.maxScannedIndexes - 1),
    ),
  },
  {
    address: at(7),
    name: "a key the phrase does not hold",
    reading: owner("argent", ARGENT_ACCOUNT_CLASS_HASH, OWNER_KEY),
  },
  { address: at(8), name: "nothing deployed" },
  {
    address: at(9),
    name: "a guardian and privacy set up elsewhere",
    poolKey: "0x123",
    reading: owner(
      "argent",
      ARGENT_ACCOUNT_CLASS_HASH,
      await phraseKey("argent", "argentx-bip44", 0),
    ),
    restriction: "guardian",
  },
  { address: "0xzz", name: "not an address" },
  { address: "0x0", name: "zero" },
  { address: `0x${at(1).slice(2).padStart(64, "0").toUpperCase()}`, name: "padded upper case" },
];

const chainOf = (cases: readonly FindCase[]): Chain =>
  Object.fromEntries(
    cases.flatMap((entry) => (entry.reading ? [[entry.address, entry.reading]] : [])),
  );

/** `wallet.findOwnAccountByAddress` for each case, over the base vault. */
export const computeFind = async (): Promise<readonly object[]> => {
  const cases = await findCases();
  const base = await baseVault();
  const rows: object[] = [];
  for (const entry of cases) {
    const { handler } = await handlerOver(await storeHolding(base), {
      chain: chainOf(cases),
      ...(entry.poolKey ? { poolKey: entry.poolKey } : {}),
      ...(entry.restriction ? { restriction: entry.restriction } : {}),
    });
    const answer = await handler({
      address: entry.address,
      networkId: "SN_MAIN",
      type: "wallet.findOwnAccountByAddress",
    });
    const candidate = (answer as { candidate?: RecoveryAccountCandidate }).candidate;
    rows.push({
      address: entry.address,
      answer,
      name: entry.name,
      reading: entry.reading ?? { kind: "not-deployed" },
      ...(candidate ? { row: rowOf(candidate) } : {}),
    });
  }
  return rows;
};

// The picks a write case sends: found by address, as the picker builds them.
const pickFor = <T extends object>(address: string, base: T): T & { readonly address: string } => ({
  ...base,
  address,
});

/** The write cases. */
export const computeWrite = async (): Promise<readonly object[]> => {
  const readyKey = await phraseKey("argent", "argentx-bip44", 3);
  const braavosKey = await phraseKey("braavos", undefined, 1);
  const ready = pickFor(PASTED, {
    accountContractType: "argent",
    accountIndex: 3,
    classHash: ARGENT_031,
    derivation: "argentx-bip44",
  });
  const braavos = pickFor(PASTED_TWO, {
    accountContractType: "braavos",
    accountIndex: 1,
    // The record keeps the base class for an account running an implementation class.
    classHash: BRAAVOS_BASE_CLASS_HASH,
  });
  const chain: Chain = {
    [PASTED]: owner("argent", ARGENT_031, readyKey),
    [PASTED_TWO]: owner("braavos", BRAAVOS_CURRENT, braavosKey),
  };
  const oz2 = { accountContractType: "openzeppelin", accountIndex: 2 };
  const base = await baseVault();
  const rows: object[] = [];
  const own = async (
    name: string,
    selections: readonly object[],
    options: { readonly chain?: Chain; readonly witness?: Chain; readonly vault?: unknown } = {},
  ) => {
    const before = options.vault ?? base;
    const store = await storeHolding(before);
    const { handler, service } = await handlerOver(store, {
      chain: options.chain ?? chain,
      ...(options.witness ? { witness: options.witness } : {}),
    });
    const answer = await handler({
      networkId: "SN_MAIN",
      selections,
      type: "wallet.importOwnAccounts",
    });
    const after = await writtenPayload(store);
    const ok = "accounts" in answer;
    if (!ok && JSON.stringify(after) !== JSON.stringify(before)) {
      throw new Error(`${name}: a refusal changed the vault`);
    }
    rows.push({
      answer,
      before: options.vault === undefined ? "base" : "imported",
      chain: options.chain ?? chain,
      ...(options.witness ? { witness: options.witness } : {}),
      flow: "importOwnAccounts",
      name,
      selections,
      ...(ok ? { after } : {}),
    });
    return { after, service };
  };
  const { after: imported, service } = await own("two picks by address beside a regular one", [
    oz2,
    ready,
    braavos,
  ]);
  await own("the same pick again", [ready], { vault: imported });
  await own("the owner rotated since", [ready], {
    chain: { ...chain, [PASTED]: owner("argent", ARGENT_031, OWNER_KEY) },
  });
  await own("upgraded since", [ready], {
    chain: { ...chain, [PASTED]: owner("argent", ARGENT_ACCOUNT_CLASS_HASH, readyKey) },
  });
  const { classHash: _class, ...classless } = ready;
  await own("no class on the pick", [classless]);
  await own("another family on chain", [{ ...braavos, address: PASTED }]);
  await own("the sources disagree", [ready], {
    witness: { [PASTED]: owner("argent", ARGENT_031, OWNER_KEY) },
  });
  await own("the witness is unreachable", [ready], { witness: { [PASTED]: "fails" } });
  await own("an openzeppelin pick with an address", [{ ...oz2, address: PASTED }]);
  await own("a padded address", [{ ...ready, address: `0x0${PASTED.slice(2)}` }]);
  await own("the pick at another index", [{ ...ready, accountIndex: 4 }]);

  // The network switch onto Sepolia with the Ready pick active: the projection the extension
  // writes for an address-picked record.
  const readyId = `SN_MAIN:${PASTED}`;
  await service.setActiveAccount({ accountId: readyId, vaultPassphrase });
  const projected = await service.ensureNetworkAccount({
    networkId: "SN_SEPOLIA",
    vaultPassphrase,
  });
  rows.push({
    flow: "ensureNetworkAccount",
    name: "the Ready pick onto Sepolia",
    projected,
    source: readyId,
  });

  // First run: an empty vault restored with the Ready pick.
  const store = createMemoryStore();
  const firstRun = await handlerOver(store, { chain, firstRun: true });
  const answer = await firstRun.handler({
    mnemonic: PARITY_MNEMONIC,
    networkId: "SN_MAIN",
    selections: [ready, oz2],
    type: "wallet.recoverAccounts",
    vaultPassphrase,
  });
  rows.push({
    after: await writtenPayload(store),
    answer,
    chain,
    flow: "recoverAccounts",
    name: "first run with a pick by address",
    selections: [ready, oz2],
  });
  return rows;
};
