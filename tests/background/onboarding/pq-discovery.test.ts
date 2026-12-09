/**
 * Discovery and restore checks for created protected accounts (issue 1140).
 * The scan lists a scheme's address only when the chain shows it funded or
 * deployed under the post-quantum class, with the signer the chain reports;
 * the restore check refuses any pick whose signer no longer matches the chain
 * or this phrase's key, and Devnet scans nothing. A
 * plain own pick upgraded in place gains the signer the chain holds, or is
 * refused when that key is not this phrase's; a requested marker is ignored.
 * Its signer is read at two endpoints, and a disagreement refuses the restore.
 */
import { describe, expect, test } from "bun:test";
import type { RecoverableAccountRef } from "@bramble/wallet-model/accounts";
import type { RecoveryAccountSelection } from "@bramble/wallet-model/recovery";
import {
  PQ_FOREIGN_KEY_REFUSAL,
  PQ_RESTORE_REFUSAL,
  type PqChainSigner,
  type PqDiscoveryDeps,
  resolvePqSelections,
  scanPqRecoveryIndex,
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
): Parameters<typeof resolvePqSelections>[0] & PqDiscoveryDeps => ({
  pqChain: async (_rpc, address) => {
    calls.push(`chain:${address}`);
    // As the production reader answers: contract not found is "undeployed".
    if (world.signers?.[address]) return world.signers[address];
    return world.deployed?.includes(address) ? { status: "unprotected" } : { status: "undeployed" };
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
    previewAccount: async ({ accountIndex }) => {
      calls.push(`plain:${accountIndex}`);
      return { ...accountFor(9, accountIndex ?? 0) };
    },
    previewPqAccount: async ({ accountIndex, scheme, legacySepolia }) => {
      calls.push(`preview:${scheme}:${accountIndex}${legacySepolia ? ":legacy" : ""}`);
      return {
        account: accountFor(legacySepolia ? scheme + 2 : scheme, accountIndex),
        publicKey: KEYS[scheme] ?? [],
      };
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

  test("restores a funded address derived with the previous Sepolia class", async () => {
    const wallet = deps({ funded: [accountFor(4, 2).address] });
    const [found] = await scanPqRecoveryIndex(wallet, input, 2, [], []);
    expect(found?.pq).toEqual({ addressScheme: 2, mode: 1, scheme: 2, legacySepolia: true });
    const selections = [pick(found?.pq)];
    expect(await resolvePqSelections(wallet, { ...input, selections })).toEqual(ok(selections));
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
    // The addresses are read concurrently, so only the set of reads is fixed.
    expect([...calls].sort()).toEqual(
      [
        "preview:1:2",
        `chain:${slh}`,
        "preview:1:2:legacy",
        "preview:2:2",
        "preview:2:2:legacy",
      ].sort(),
    );
  });

  test("lists what it finds in scheme order", async () => {
    const found = await scanPqRecoveryIndex(deps({ funded: [falcon, slh] }), input, 2, [], []);
    expect(found.map((entry) => entry.account.address)).toEqual([slh, falcon]);
  });

  test("scans both mainnet schemes and skips the historical Sepolia class", async () => {
    const calls: string[] = [];
    const found = await scanPqRecoveryIndex(
      deps({ funded: [falcon] }, calls),
      { ...input, networkId: "SN_MAIN" },
      2,
      [],
      [],
    );
    expect(found.map((entry) => entry.pq)).toEqual([{ addressScheme: 2, scheme: 2, mode: 1 }]);
    expect(calls).toEqual(["preview:1:2", "preview:2:2"]);
  });
  test("Devnet has no declared class, so nothing is derived", async () => {
    const calls: string[] = [];
    const found = await scanPqRecoveryIndex(
      deps({ funded: [slh] }, calls),
      { ...input, networkId: "SN_DEVNET" },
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

const ok = (selections: readonly RecoveryAccountSelection[]) => ({ selections: [...selections] });

describe("re-proving post-quantum picks before a restore", () => {
  const protectedFalcon = {
    deployed: [slh],
    signers: { [slh]: { key: KEYS[2] ?? [], mode: 2, scheme: 2, status: "protected" } },
  } as World;

  test("passes when the chain holds exactly the picked signer and this phrase's key", async () => {
    const selections = [pick({ addressScheme: 1, mode: 2, scheme: 2 })];
    expect(await resolvePqSelections(deps(protectedFalcon), { ...input, selections })).toEqual(
      ok(selections),
    );
  });

  test("refuses a pick whose scheme, mode or key no longer matches", async () => {
    for (const pq of [
      { addressScheme: 1, mode: 1, scheme: 2 },
      { addressScheme: 1, mode: 2, scheme: 1 },
    ] as const) {
      expect(
        await resolvePqSelections(deps(protectedFalcon), { ...input, selections: [pick(pq)] }),
      ).toEqual({ error: PQ_RESTORE_REFUSAL });
    }
    const otherKey = {
      ...protectedFalcon,
      signers: { [slh]: { key: ["0xff"], mode: 2, scheme: 2, status: "protected" } },
    } as World;
    expect(
      await resolvePqSelections(deps(otherKey), {
        ...input,
        selections: [pick({ addressScheme: 1, mode: 2, scheme: 2 })],
      }),
    ).toEqual({ error: PQ_RESTORE_REFUSAL });
  });

  test("an undeployed pick must be at its creation signer", async () => {
    const creation = [pick({ addressScheme: 1, mode: 1, scheme: 1 })];
    expect(await resolvePqSelections(deps({}), { ...input, selections: creation })).toEqual(
      ok(creation),
    );
    expect(
      await resolvePqSelections(deps({}), {
        ...input,
        selections: [pick({ addressScheme: 1, mode: 2, scheme: 1 })],
      }),
    ).toEqual({ error: PQ_RESTORE_REFUSAL });
  });

  test("Devnet refuses a post-quantum pick and reads nothing for a plain one", async () => {
    const calls: string[] = [];
    const plain = { ...pick(undefined), pqUpgraded: { mode: 1, scheme: 1 } } as const;
    expect(
      await resolvePqSelections(deps({}, calls), {
        ...input,
        networkId: "SN_DEVNET",
        selections: [plain],
      }),
    ).toEqual(ok([pick(undefined)]));
    expect(calls).toEqual([]);
    expect(
      await resolvePqSelections(deps({}), {
        ...input,
        networkId: "SN_DEVNET",
        selections: [pick({ addressScheme: 1, mode: 1, scheme: 1 })],
      }),
    ).toEqual({ error: PQ_RESTORE_REFUSAL });
  });
});

describe("recovery reads the coordinate it restores (fix verification)", () => {
  test("an undeployed plain account restores as it is: not-found is undeployed", async () => {
    // The harness answers like the production reader: no contract → undeployed.
    expect(
      await resolvePqSelections(deps({}), { ...input, selections: [pick(undefined)] }),
    ).toEqual(ok([pick(undefined)]));
  });

  test("the pick's class and key ladder go to the preview, and an owner match is read", async () => {
    const seen: unknown[] = [];
    const calls: string[] = [];
    const base = deps({}, calls);
    const spying = {
      ...base,
      wallet: {
        ...base.wallet,
        previewAccount: async (
          request: Parameters<NonNullable<typeof base.wallet.previewAccount>>[0],
        ) => {
          seen.push(request);
          return accountFor(9, request.accountIndex ?? 0);
        },
      },
    };
    const matched = { ...pick(undefined), address: "0xabc", classHash: "0x777" };
    await resolvePqSelections(spying, { ...input, selections: [matched] });
    expect(seen).toEqual([
      expect.objectContaining({ classHash: "0x777", derivation: "starknet-bip44" }),
    ]);
    expect(calls).toContain("chain:0xabc");
  });

  test("a wallet that cannot preview refuses on a network with the class", async () => {
    const base = deps({});
    const { previewAccount: _plain, ...noPlain } = base.wallet;
    const { previewPqAccount: _pq, ...noPq } = base.wallet;
    for (const wallet of [noPlain, noPq]) {
      expect(
        await resolvePqSelections({ ...base, wallet }, { ...input, selections: [pick(undefined)] }),
      ).toEqual({ error: PQ_RESTORE_REFUSAL });
    }
  });
});

describe("own accounts upgraded in place", () => {
  const plainAddress = accountFor(9, 2).address;
  const upgraded = (key: readonly string[]) =>
    ({
      deployed: [plainAddress],
      signers: { [plainAddress]: { key, mode: 1, scheme: 2, status: "protected" } },
    }) as World;

  test("a plain pick the chain shows protected with this phrase's key gains that signer", async () => {
    const calls: string[] = [];
    expect(
      await resolvePqSelections(deps(upgraded(KEYS[2] ?? []), calls), {
        ...input,
        selections: [pick(undefined)],
      }),
    ).toEqual(ok([{ ...pick(undefined), pqUpgraded: { mode: 1, scheme: 2 } }]));
    // Read at two endpoints, which agree.
    expect(calls).toEqual([
      "plain:2",
      `chain:${plainAddress}`,
      `chain:${plainAddress}`,
      "preview:2:2",
    ]);
  });

  test("two endpoints disagreeing about the signer refuse the restore", async () => {
    const protectedSigner = upgraded(KEYS[2] ?? []).signers?.[plainAddress];
    for (const lagging of [
      { status: "unprotected" },
      { status: "undeployed" },
      { key: ["0xff"], mode: 1, scheme: 2, status: "protected" },
    ] as const) {
      const endpoints: string[] = [];
      const split = {
        ...deps({}),
        // The primary has seen the upgrade; the second node lags it.
        pqChain: async (rpcUrls: readonly string[]): Promise<PqChainSigner> => {
          endpoints.push(rpcUrls.join());
          return endpoints.length === 1 && protectedSigner ? protectedSigner : lagging;
        },
      };
      expect(await resolvePqSelections(split, { ...input, selections: [pick(undefined)] })).toEqual(
        { error: PQ_RESTORE_REFUSAL },
      );
      expect(endpoints).toHaveLength(2);
      expect(new Set(endpoints).size).toBe(2);
      expect(endpoints.some((url) => url.includes("cartridge"))).toBe(false);
    }
  });

  test("an unprotected answer from one endpoint and undeployed from the other restores as it is", async () => {
    let reads = 0;
    const mixed = {
      ...deps({}),
      pqChain: async (): Promise<PqChainSigner> => {
        reads += 1;
        return reads === 1 ? { status: "unprotected" } : { status: "undeployed" };
      },
    };
    expect(await resolvePqSelections(mixed, { ...input, selections: [pick(undefined)] })).toEqual(
      ok([pick(undefined)]),
    );
  });

  test("a plain pick protected by another key is refused, never restored Stark-only", async () => {
    expect(
      await resolvePqSelections(deps(upgraded(["0xff"])), {
        ...input,
        selections: [pick(undefined)],
      }),
    ).toEqual({ error: PQ_FOREIGN_KEY_REFUSAL });
  });

  test("an unprotected plain pick is unchanged, and a requested marker is dropped", async () => {
    const requested = { ...pick(undefined), pqUpgraded: { mode: 2, scheme: 1 } } as const;
    expect(await resolvePqSelections(deps({}), { ...input, selections: [requested] })).toEqual(
      ok([pick(undefined)]),
    );
  });

  test("a chain read failure refuses the restore (fails closed)", async () => {
    const failing = {
      ...deps({}),
      pqChain: async () => {
        throw new Error("rpc down");
      },
    };
    await expect(
      resolvePqSelections(failing, { ...input, selections: [pick(undefined)] }),
    ).rejects.toThrow("rpc down");
  });
});

describe("an undeployed pick is corroborated (review finding 5)", () => {
  test("two endpoints must agree it is undeployed; one saying deployed checks the signer", async () => {
    const calls: string[] = [];
    const base = deps(
      { signers: { [slh]: { key: KEYS[1] ?? [], mode: 2, scheme: 1, status: "protected" } } },
      calls,
    );
    const witnesses: string[] = [];
    const split = {
      ...base,
      runtimeRpc: {
        ...base.runtimeRpc,
        // The primary says undeployed; the second endpoint has seen it deployed.
        getDeploymentStatus: async ({ rpcUrls }: { readonly rpcUrls: readonly string[] }) => {
          witnesses.push(rpcUrls.join());
          return witnesses.length > 1;
        },
      } as never,
    };
    const creation = [pick({ addressScheme: 1, mode: 1, scheme: 1 })];
    expect(await resolvePqSelections(split, { ...input, selections: creation })).toEqual({
      error: PQ_RESTORE_REFUSAL,
    });
    expect(witnesses).toHaveLength(2);
    expect(new Set(witnesses).size).toBe(2);
    expect(witnesses.some((url) => url.includes("cartridge"))).toBe(false);
    expect(calls).toContain(`chain:${slh}`);
  });
});
