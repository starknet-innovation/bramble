/**
 * Discovery and restore checks for created protected accounts (issue 1140).
 * The scan lists a scheme's address only when the chain shows it funded or
 * deployed under the post-quantum class, with the signer the chain reports;
 * the restore check refuses any pick whose signer no longer matches the chain
 * or this phrase's key, and Mainnet (no post-quantum class) scans nothing.
 */
import { describe, expect, test } from "bun:test";
import type { RecoverableAccountRef } from "@bramble/wallet-model/accounts";
import type { RecoveryAccountSelection } from "@bramble/wallet-model/recovery";
import {
  PQ_RESTORE_REFUSAL,
  type PqChainSigner,
  type PqDiscoveryDeps,
  scanPqRecoveryIndex,
  verifyPqSelections,
} from "../../../apps/extension/src/background/onboarding/pq-discovery";

const KEYS: Record<number, readonly string[]> = { 1: ["0xa1", "0xa2"], 2: ["0xb1"] };

const accountFor = (scheme: number, index: number): RecoverableAccountRef => ({
  accountContractType: "openzeppelin",
  address: `0x${(0x1000 * scheme + index).toString(16)}`,
  classHash: "0x5678",
  derivation: { accountIndex: index, addressIndex: 0, kind: "starknet-bip44" },
  id: `SN_SEPOLIA:0x${(0x1000 * scheme + index).toString(16)}`,
  networkId: "SN_SEPOLIA",
  publicKeyX: "0x4",
  publicKeyY: "0x5",
});

type World = {
  readonly deployed?: readonly string[];
  readonly funded?: readonly string[];
  readonly signers?: Record<string, PqChainSigner>;
};

const deps = (
  world: World,
  calls: string[] = [],
): PqDiscoveryDeps & {
  readonly preferencesStore: { read: () => Promise<never> };
} => ({
  pqChain: async (_rpc, address) => {
    calls.push(`chain:${address}`);
    return world.signers?.[address] ?? { status: "unprotected" };
  },
  preferencesStore: { read: async () => ({}) as never },
  runtimeRpc: {
    getDeploymentStatus: async ({ accountAddress }: { readonly accountAddress: string }) =>
      world.deployed?.includes(accountAddress) ?? false,
    getTokenBalances: async ({ accountAddress }: { readonly accountAddress: string }) =>
      world.funded?.includes(accountAddress)
        ? [{ balance: "5", formatted: "0.000000000000000005", symbol: "STRK" }]
        : [{ balance: "0", formatted: "0", symbol: "STRK" }],
  } as unknown as PqDiscoveryDeps["runtimeRpc"],
  wallet: {
    previewPqAccount: async ({ accountIndex, scheme }) => {
      calls.push(`preview:${scheme}:${accountIndex}`);
      return { account: accountFor(scheme, accountIndex), publicKey: KEYS[scheme] ?? [] };
    },
  },
});

const input = { mnemonic: "phrase", networkId: "SN_SEPOLIA" as const };
const slh = accountFor(1, 2).address;
const falcon = accountFor(2, 2).address;

describe("scanning for created protected accounts", () => {
  test("lists a funded undeployed address at its creation signer", async () => {
    const found = await scanPqRecoveryIndex(deps({ funded: [slh] }), input, 2, [], []);
    expect(found).toEqual([
      {
        account: accountFor(1, 2),
        deployed: false,
        funded: true,
        pq: { addressScheme: 1, mode: 1, scheme: 1 },
      },
    ]);
  });

  test("lists a deployed one with the signer the chain reports", async () => {
    const signers = { [falcon]: { key: KEYS[2] ?? [], mode: 2, scheme: 2, status: "protected" } };
    const found = await scanPqRecoveryIndex(
      deps({ deployed: [falcon], signers } as World),
      input,
      2,
      [],
      [],
    );
    expect(found).toEqual([
      {
        account: accountFor(2, 2),
        deployed: true,
        funded: false,
        pq: { addressScheme: 2, mode: 2, scheme: 2 },
      },
    ]);
  });

  test("skips unused addresses and a deployed one the class no longer runs", async () => {
    const calls: string[] = [];
    expect(await scanPqRecoveryIndex(deps({ deployed: [slh] }, calls), input, 2, [], [])).toEqual(
      [],
    );
    expect(calls).toEqual(["preview:1:2", `chain:${slh}`, "preview:2:2"]);
  });

  test("Mainnet has no post-quantum class, so nothing is derived", async () => {
    const calls: string[] = [];
    const found = await scanPqRecoveryIndex(
      deps({ funded: [slh] }, calls),
      { ...input, networkId: "SN_MAIN" },
      2,
      [],
      [],
    );
    expect(found).toEqual([]);
    expect(calls).toEqual([]);
  });
});

const pick = (pq: RecoveryAccountSelection["pq"]): RecoveryAccountSelection => ({
  accountContractType: "openzeppelin",
  accountIndex: 2,
  ...(pq ? { pq } : {}),
});

describe("re-proving post-quantum picks before a restore", () => {
  const protectedFalcon = {
    deployed: [slh],
    signers: { [slh]: { key: KEYS[2] ?? [], mode: 2, scheme: 2, status: "protected" } },
  } as World;

  test("passes when the chain holds exactly the picked signer and this phrase's key", async () => {
    const selections = [pick({ addressScheme: 1, mode: 2, scheme: 2 })];
    expect(await verifyPqSelections(deps(protectedFalcon), { ...input, selections })).toBeNull();
  });

  test("refuses a pick whose scheme, mode or key no longer matches", async () => {
    for (const pq of [
      { addressScheme: 1, mode: 1, scheme: 2 },
      { addressScheme: 1, mode: 2, scheme: 1 },
    ] as const) {
      expect(
        await verifyPqSelections(deps(protectedFalcon), { ...input, selections: [pick(pq)] }),
      ).toEqual({ error: PQ_RESTORE_REFUSAL });
    }
    const otherKey = {
      ...protectedFalcon,
      signers: { [slh]: { key: ["0xff"], mode: 2, scheme: 2, status: "protected" } },
    } as World;
    expect(
      await verifyPqSelections(deps(otherKey), {
        ...input,
        selections: [pick({ addressScheme: 1, mode: 2, scheme: 2 })],
      }),
    ).toEqual({ error: PQ_RESTORE_REFUSAL });
  });

  test("an undeployed pick must be at its creation signer", async () => {
    expect(
      await verifyPqSelections(deps({}), {
        ...input,
        selections: [pick({ addressScheme: 1, mode: 1, scheme: 1 })],
      }),
    ).toBeNull();
    expect(
      await verifyPqSelections(deps({}), {
        ...input,
        selections: [pick({ addressScheme: 1, mode: 2, scheme: 1 })],
      }),
    ).toEqual({ error: PQ_RESTORE_REFUSAL });
  });

  test("plain picks pass untouched and Mainnet refuses a post-quantum pick", async () => {
    const calls: string[] = [];
    expect(
      await verifyPqSelections(deps({}, calls), { ...input, selections: [pick(undefined)] }),
    ).toBeNull();
    expect(calls).toEqual([]);
    expect(
      await verifyPqSelections(deps({}), {
        ...input,
        networkId: "SN_MAIN",
        selections: [pick({ addressScheme: 1, mode: 1, scheme: 1 })],
      }),
    ).toEqual({ error: PQ_RESTORE_REFUSAL });
  });
});
