/**
 * Quantum protection on chain (issue 1140).
 *
 * Turning protection on is exactly two calls, the proof binds chain and
 * account, a new protected account's address is reproducible from its keys,
 * and an account is reported protected only when the chain says so.
 */
import { describe, expect, test } from "bun:test";
import {
  isProtectionConfirmed,
  pqAccountDeployment,
  pqKeyProofHash,
  pqUpgradeCalls,
  readPqObservation,
  readPqOnChainState,
  readPqPublicKey,
  withPqValidationGas,
} from "@bramble/starknet/post-quantum-account";
import {
  LEGACY_SEPOLIA_PQ_CLASS,
  PQ_MODE_HYBRID,
  PQ_MODE_PQ_ONLY,
  PQ_SCHEME_FALCON,
  PQ_SCHEME_SLH_DSA,
  pqAccountClassHash,
} from "@bramble/wallet-model/post-quantum";
import type { RpcProvider } from "starknet";

const felts = (count: number, start = 1): string[] =>
  Array.from({ length: count }, (_, index) => `0x${(index + start).toString(16)}`);
const SLH_KEY = felts(2, 0x100);
const SLH_PROOF = felts(491);
const CLASS = "0x11c4e33b11eae2f9d15a04b580ce9b925f37ce863990508e079a1dedbc35908";
const ACCOUNT = "0x123";
const SEPOLIA = "0x534e5f5345504f4c4941";

describe("proof of possession", () => {
  test("binds chain, account, scheme and key", () => {
    const base = pqKeyProofHash(SEPOLIA, ACCOUNT, PQ_SCHEME_SLH_DSA, SLH_KEY);
    expect(pqKeyProofHash(SEPOLIA, ACCOUNT, PQ_SCHEME_SLH_DSA, SLH_KEY)).toBe(base);
    expect(pqKeyProofHash("0x534e5f4d41494e", ACCOUNT, PQ_SCHEME_SLH_DSA, SLH_KEY)).not.toBe(base);
    expect(pqKeyProofHash(SEPOLIA, "0x124", PQ_SCHEME_SLH_DSA, SLH_KEY)).not.toBe(base);
    expect(pqKeyProofHash(SEPOLIA, ACCOUNT, PQ_SCHEME_SLH_DSA, felts(2, 0x101))).not.toBe(base);
  });

  test("refuses a key of the wrong shape", () => {
    expect(() => pqKeyProofHash(SEPOLIA, ACCOUNT, PQ_SCHEME_FALCON, SLH_KEY)).toThrow();
  });
});

describe("turn-on multicall", () => {
  test("is exactly upgrade then initialize_pq, both to the account", () => {
    const calls = pqUpgradeCalls({
      accountAddress: ACCOUNT,
      mode: PQ_MODE_HYBRID,
      pqClassHash: CLASS,
      proof: SLH_PROOF,
      publicKey: SLH_KEY,
      scheme: PQ_SCHEME_SLH_DSA,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      calldata: [CLASS],
      contractAddress: ACCOUNT,
      entrypoint: "upgrade",
    });
    const initialize = calls[1];
    expect(initialize?.entrypoint).toBe("initialize_pq");
    expect(initialize?.contractAddress).toBe(ACCOUNT);
    const calldata = (initialize?.calldata ?? []) as string[];
    expect(calldata.slice(0, 5)).toEqual(["0x1", "0x1", "0x2", ...SLH_KEY]);
    expect(calldata[5]).toBe("0x1eb");
    expect(calldata).toHaveLength(5 + 1 + 491);
  });

  test("refuses a truncated proof", () => {
    expect(() =>
      pqUpgradeCalls({
        accountAddress: ACCOUNT,
        mode: PQ_MODE_HYBRID,
        pqClassHash: CLASS,
        proof: SLH_PROOF.slice(1),
        publicKey: SLH_KEY,
        scheme: PQ_SCHEME_SLH_DSA,
      }),
    ).toThrow();
  });
});

describe("new protected account", () => {
  test("salt is the Stark key; PQ-only stores zero but keeps the salt", () => {
    const hybrid = pqAccountDeployment("0xabc", PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, SLH_KEY, CLASS);
    const pqOnly = pqAccountDeployment("0xabc", PQ_SCHEME_SLH_DSA, PQ_MODE_PQ_ONLY, SLH_KEY, CLASS);
    expect(hybrid.addressSalt).toBe("0xabc");
    expect(pqOnly.addressSalt).toBe("0xabc");
    expect(hybrid.constructorCalldata[0]).toBe("0xabc");
    expect(pqOnly.constructorCalldata[0]).toBe("0x0");
    expect(hybrid.contractAddress).not.toBe(pqOnly.contractAddress);
    expect(pqAccountDeployment("0xabc", PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, SLH_KEY, CLASS)).toEqual(
      hybrid,
    );
  });

  test("refuses a zero Stark key", () => {
    expect(() =>
      pqAccountDeployment("0x0", PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, SLH_KEY, CLASS),
    ).toThrow();
  });
});

const provider = (classHash: string, scheme: string, mode: string): RpcProvider =>
  ({
    callContract: async ({ entrypoint }: { entrypoint: string }) =>
      entrypoint === "get_pq_scheme" ? [scheme] : [mode],
    getClassHashAt: async () => classHash,
  }) as unknown as RpcProvider;

describe("on-chain confirmation", () => {
  test("protected only with the PQ class and the expected scheme and mode", async () => {
    const state = await readPqOnChainState(provider(CLASS, "0x1", "0x1"), ACCOUNT, CLASS);
    expect(state).toEqual({ mode: 1, scheme: 1, status: "protected" });
    expect(isProtectionConfirmed(state, { mode: 1, scheme: 1 })).toBe(true);
    expect(isProtectionConfirmed(state, { mode: 1, scheme: 2 })).toBe(false);
  });

  test("the PQ class without a key yet is not protected", async () => {
    const state = await readPqOnChainState(provider(CLASS, "0x0", "0x0"), ACCOUNT, CLASS);
    expect(state).toEqual({ status: "unprotected" });
  });

  test("recognizes the previous deployment only on Sepolia", async () => {
    const expected = pqAccountClassHash("SN_SEPOLIA") as string;
    for (const [chain, status] of [
      [SEPOLIA, "protected"],
      ["0x534e5f4d41494e", "unprotected"],
    ] as const) {
      const rpc = Object.assign(provider(LEGACY_SEPOLIA_PQ_CLASS, "0x2", "0x1"), {
        getChainId: async () => chain,
      });
      expect((await readPqOnChainState(rpc, ACCOUNT, expected)).status).toBe(status);
    }
  });

  test("another class is not protected, whatever it reports", async () => {
    const state = await readPqOnChainState(provider("0x999", "0x1", "0x1"), ACCOUNT, CLASS);
    expect(state).toEqual({ status: "unprotected" });
  });

  test("undeployed only when the node answers contract not found", async () => {
    const failing = (error: Error): RpcProvider =>
      ({
        getClassHashAt: async () => {
          throw error;
        },
      }) as unknown as RpcProvider;
    const notFound = Object.assign(new Error("RPC: starknet_getClassHashAt"), {
      baseError: { code: 20, message: "Contract not found" },
    });
    expect(await readPqOnChainState(failing(notFound), ACCOUNT, CLASS)).toEqual({
      status: "undeployed",
    });
    // A timeout or any other failure is never read as undeployed.
    await expect(
      readPqOnChainState(failing(new Error("fetch failed")), ACCOUNT, CLASS),
    ).rejects.toThrow("fetch failed");
  });
});

describe("fees and recovery reads", () => {
  test("adds the scheme's validation gas to the L2 amount only", () => {
    const bounds = {
      l1_data_gas: { max_amount: 100n, max_price_per_unit: 7n },
      l1_gas: { max_amount: 0n, max_price_per_unit: 5n },
      l2_gas: { max_amount: 2_000_000n, max_price_per_unit: 3n },
    };
    const raised = withPqValidationGas(bounds, PQ_SCHEME_SLH_DSA, false);
    expect(raised.l2_gas).toEqual({ max_amount: 38_000_000n, max_price_per_unit: 3n });
    expect(raised.l1_data_gas).toEqual(bounds.l1_data_gas);
    expect(withPqValidationGas(bounds, PQ_SCHEME_FALCON, false).l2_gas.max_amount).toBe(
      36_000_000n,
    );
  });

  test("keeps the higher Falcon floor where the original Sepolia class may be in use", () => {
    const bounds = {
      l1_data_gas: { max_amount: 100n, max_price_per_unit: 7n },
      l1_gas: { max_amount: 0n, max_price_per_unit: 5n },
      l2_gas: { max_amount: 2_000_000n, max_price_per_unit: 3n },
    };
    expect(withPqValidationGas(bounds, PQ_SCHEME_FALCON, true).l2_gas.max_amount).toBe(56_000_000n);
    expect(withPqValidationGas(bounds, PQ_SCHEME_SLH_DSA, true).l2_gas.max_amount).toBe(
      38_000_000n,
    );
  });

  test("reads a length-prefixed key and refuses a malformed one", async () => {
    const reply = (felts: string[]) =>
      ({ callContract: async () => felts }) as unknown as RpcProvider;
    await expect(readPqPublicKey(reply(["0x2", "0x0a", "0xb"]), ACCOUNT)).resolves.toEqual([
      "0xa",
      "0xb",
    ]);
    await expect(readPqPublicKey(reply(["0x0"]), ACCOUNT)).resolves.toEqual([]);
    await expect(readPqPublicKey(reply(["0x3", "0xa"]), ACCOUNT)).rejects.toThrow();
  });
});

describe("one consistent observation", () => {
  const BLOCK = { block_hash: "0xb10c", block_number: 7 };
  // Answers per block: "latest" says another mode and key than the pinned
  // block, so a read that strays from the pin shows up in the result.
  const pinnedProvider = (seen: string[], options: { readonly skewOnce?: boolean } = {}) => {
    let skew = options.skewOnce ?? false;
    return {
      callContract: async (
        { entrypoint }: { entrypoint: string },
        blockId: string,
      ): Promise<string[]> => {
        seen.push(`${entrypoint}@${blockId}`);
        const pinned = blockId === BLOCK.block_hash;
        if (entrypoint === "get_pq_scheme") return ["0x1"];
        if (entrypoint === "get_pq_mode") return [pinned ? "0x1" : "0x2"];
        return pinned ? ["0x2", "0xa", "0xb"] : ["0x2", "0xc", "0xd"];
      },
      getBlockLatestAccepted: async () => BLOCK,
      getClassHashAt: async (_address: string, blockId: string) => {
        seen.push(`class@${blockId}`);
        if (skew) {
          skew = false;
          throw Object.assign(new Error("Block not found"), {
            baseError: { code: 24, message: "Block not found" },
          });
        }
        return CLASS;
      },
    } as unknown as RpcProvider;
  };

  test("class, scheme, mode and key are all read at one pinned block", async () => {
    const seen: string[] = [];
    const observed = await readPqObservation(pinnedProvider(seen), ACCOUNT, CLASS);
    expect(observed).toEqual({
      key: ["0xa", "0xb"],
      state: { mode: 1, scheme: 1, status: "protected" },
    });
    expect(seen.every((read) => read.endsWith(`@${BLOCK.block_hash}`))).toBe(true);
    expect(seen).toHaveLength(4);
  });

  test("a node that does not know the pinned block yet is re-pinned, not read at latest", async () => {
    const seen: string[] = [];
    const observed = await readPqObservation(
      pinnedProvider(seen, { skewOnce: true }),
      ACCOUNT,
      CLASS,
    );
    expect(observed.key).toEqual(["0xa", "0xb"]);
    expect(seen.some((read) => read.endsWith("@latest"))).toBe(false);
  });

  test("undeployed only on contract not found at the pinned block", async () => {
    const provider = {
      getBlockLatestAccepted: async () => BLOCK,
      getClassHashAt: async () => {
        throw Object.assign(new Error("RPC: starknet_getClassHashAt"), {
          baseError: { code: 20, message: "Contract not found" },
        });
      },
    } as unknown as RpcProvider;
    expect(await readPqObservation(provider, ACCOUNT, CLASS)).toEqual({
      key: [],
      state: { status: "undeployed" },
    });
  });
});
