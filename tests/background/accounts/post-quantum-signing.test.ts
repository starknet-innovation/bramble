/**
 * The one signing chokepoint (issue 1140): every runtime RPC call that signs
 * for an own account resolves the signing policy. A protected account is
 * signed post-quantum on the lanes that can carry it (invoke, Send) and
 * refused on any other; a turn-on blocks; an ordinary account signs Stark
 * with no chain read, aborts if a turn-on starts mid-flight, and on a
 * failure that reveals protection asks for a fresh review. Off-chain
 * signatures (SNIP-12, SNIP-9) take the same decision.
 */
import { describe, expect, test } from "bun:test";
import { IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import type { InvokeInput } from "@bramble/starknet/rpc-submit";
import { RpcError } from "starknet";
import {
  PQ_LANE_UNAVAILABLE,
  type PqSigningDeps,
  protectedAccountSigner,
  withPostQuantumSigning,
} from "../../../apps/extension/src/background/accounts/post-quantum-signing";
import { createPqActivationLocks } from "../../../apps/extension/src/background/accounts/pq-activation-lock";
import {
  PQ_REVIEW_AGAIN,
  PQ_TURNING_ON,
} from "../../../apps/extension/src/background/accounts/pq-guard";
import type { RuntimeRpc } from "../../../apps/extension/src/background/runtime/runtime-rpc";

const PASS = "correct horse battery staple";
const protectedId = "SN_SEPOLIA:0x1";
const SIGNER = { mode: 1, origin: "upgraded", publicKey: ["0x1", "0x2"], scheme: 1 } as const;

const accountFor = (id: string, accountContractType = "openzeppelin") => ({
  accountContractType,
  address: id.split(":")[1] ?? "0x0",
  classHash: "0x5678",
  derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" },
  id,
  networkId: "SN_SEPOLIA",
});

const starkSigner = async () => ({ r: "0xr", s: "0xs" });
const input = (id: string, accountContractType = "openzeppelin") =>
  ({
    account: accountFor(id, accountContractType),
    calls: [{}],
    signHash: starkSigner,
  }) as unknown as InvokeInput;

const signingDeps = (
  options: {
    readonly chainReads?: string[];
    readonly chainProtected?: boolean;
    readonly signed?: string[];
    readonly recorded?: Record<string, typeof SIGNER>;
    readonly duringSign?: () => void;
  } = {},
): PqSigningDeps => {
  const recorded: Record<string, typeof SIGNER> = options.recorded ?? { [protectedId]: SIGNER };
  return {
    chain: async (_urls: unknown, address: string) => {
      options.chainReads?.push(address);
      return options.chainProtected
        ? { key: SIGNER.publicKey, state: { mode: 1, scheme: 1, status: "protected" } }
        : { key: [], state: { status: "unprotected" } };
    },
    locks: createPqActivationLocks(),
    preferencesStore: { read: async () => ({}) },
    wallet: {
      readPqState: async ({ accountId }: { accountId: string }) =>
        recorded[accountId] ? { signer: recorded[accountId] } : {},
      recordPqSigner: async ({
        accountId,
        signer,
      }: {
        accountId: string;
        signer: typeof SIGNER;
      }) => {
        recorded[accountId] = signer;
        return true;
      },
      signAccountHash: async ({ messageHash }: { messageHash: string }) => {
        options.signed?.push(messageHash);
        options.duringSign?.();
        return ["1", "1", "0xr", "0xs"];
      },
    },
  } as unknown as PqSigningDeps;
};

const session = (passphrase: string | null) => ({
  generation: () => 1,
  isUnlocked: () => true,
  peekPassphrase: () => passphrase,
});

const harness = (deps: PqSigningDeps, passphrase: string | null = PASS) => {
  const seen: Record<string, unknown>[] = [];
  const record = async (value: Record<string, unknown>) => {
    seen.push(value);
    if (typeof value["signHash"] === "function" && !value["pq"]) {
      await (value["signHash"] as (hash: string) => Promise<unknown>)("0xabc");
    }
    return { transactionHash: "0x9" };
  };
  const rpc = {
    estimateInvokeFee: record,
    getTokenBalances: () => "sync read",
    submitAccountDeployment: record,
    submitDeclareTransaction: record,
    submitErc20Transfer: record,
    submitInvokeTransaction: record,
  } as unknown as RuntimeRpc;
  return { rpc: withPostQuantumSigning(rpc, deps, session(passphrase)), seen };
};

describe("a protected account", () => {
  test("invoke and Send are estimated and signed with its post-quantum signer", async () => {
    const signed: string[] = [];
    const { rpc, seen } = harness(signingDeps({ signed }));
    await rpc.estimateInvokeFee(input(protectedId));
    await rpc.submitInvokeTransaction(input(protectedId));
    await rpc.submitErc20Transfer(input(protectedId) as never);
    const pq = seen.map((value) => (value["pq"] as InvokeInput["pq"])?.scheme);
    expect(pq).toEqual([1, 1, 1]);
    expect(await (seen[2]?.["pq"] as InvokeInput["pq"])?.signAccountHash("0xabc")).toEqual([
      "1",
      "1",
      "0xr",
      "0xs",
    ]);
    expect(signed).toEqual(["0xabc"]);
  });

  test("a lane that cannot carry its signer is refused, never signed Stark-only", async () => {
    const { rpc, seen } = harness(signingDeps());
    await expect(rpc.submitDeclareTransaction(input(protectedId) as never)).rejects.toThrow(
      PQ_LANE_UNAVAILABLE,
    );
    await expect(rpc.submitAccountDeployment(input(protectedId) as never)).rejects.toThrow(
      PQ_LANE_UNAVAILABLE,
    );
    expect(seen).toEqual([]);
  });
});

const nodeError = (code: number, message: string, data: unknown) =>
  new RpcError({ code, data, message } as never, "starknet_addInvokeTransaction", {});
const validationRefusal = () =>
  nodeError(55, "Account validation failed", "Execution failed: Out of gas");
const failingRpc = (deps: PqSigningDeps, failure: () => unknown) =>
  withPostQuantumSigning(
    {
      submitInvokeTransaction: async () => {
        throw failure();
      },
    } as unknown as RuntimeRpc,
    deps,
    session(PASS),
  );

describe("an ordinary account", () => {
  test("signs Stark with no chain read, and reads are forwarded as they were", async () => {
    const chainReads: string[] = [];
    const { rpc, seen } = harness(signingDeps({ chainReads, recorded: {} }));
    await rpc.submitErc20Transfer(input("SN_SEPOLIA:0x2") as never);
    await rpc.submitInvokeTransaction(input(protectedId, "argent"));
    expect(seen.map((value) => value["pq"])).toEqual([undefined, undefined]);
    // The background reconcile may read once; the signature never waits on it.
    expect(chainReads.filter((address) => address === "0x2").length).toBeLessThanOrEqual(1);
    expect(rpc.getTokenBalances({} as never)).toBe("sync read" as never);
  });

  test("aborts at the signing boundary when a turn-on starts mid-flight", async () => {
    const deps = signingDeps({ recorded: {} });
    let release = () => {};
    const rpc = withPostQuantumSigning(
      {
        submitInvokeTransaction: async (value: InvokeInput) => {
          // A turn-on for the same account begins while this one is in flight.
          release = (deps.locks as ReturnType<typeof createPqActivationLocks>).begin(
            "SN_SEPOLIA:0x2",
            {},
          );
          await value.signHash("0xabc");
          return { transactionHash: "0x9" };
        },
      } as unknown as RuntimeRpc,
      deps,
      session(PASS),
    );
    await expect(rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x2"))).rejects.toThrow(
      PQ_TURNING_ON,
    );
    release();
  });

  test("a validation refusal that reveals protection records the signer and asks for a fresh review", async () => {
    const deps = signingDeps({ chainProtected: true, recorded: {} });
    const rpc = failingRpc(deps, () => validationRefusal());
    await expect(rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x2"))).rejects.toThrow(
      PQ_REVIEW_AGAIN,
    );
  });

  test("any other failure keeps its own error even when the chain shows protection", async () => {
    // Code 55 also carries the node's balance and fee answers: not a refusal.
    const balance = nodeError(55, "Insufficient account balance", "max fee exceeds balance");
    const rpc = failingRpc(signingDeps({ chainProtected: true, recorded: {} }), () => balance);
    await expect(rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x21"))).rejects.toBe(balance);
  });

  test("an indeterminate write is returned untouched", async () => {
    const indeterminate = new IndeterminateRpcWriteError("Submission unknown");
    const rpc = failingRpc(
      signingDeps({ chainProtected: true, recorded: {} }),
      () => indeterminate,
    );
    await expect(rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x22"))).rejects.toBe(indeterminate);
  });

  test("concurrent refusals for one account share one chain read", async () => {
    const chainReads: string[] = [];
    const deps = signingDeps({ chainProtected: true, chainReads, recorded: {} });
    const rpc = failingRpc(deps, () => validationRefusal());
    const both = await Promise.allSettled([
      rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x23")),
      rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x23")),
    ]);
    expect(both.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(chainReads.filter((address) => address === "0x23")).toHaveLength(1);
  });

  test("a reconcile that hangs is abandoned and the original refusal is returned", async () => {
    const refusal = validationRefusal();
    const deps = {
      ...signingDeps({ recorded: {} }),
      chain: () => new Promise<never>(() => {}),
      reconcileTimeoutMs: 20,
    } as unknown as PqSigningDeps;
    const rpc = failingRpc(deps, () => refusal);
    await expect(rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x24"))).rejects.toBe(refusal);
  });

  test("a failure on an account the chain shows unprotected keeps its own error", async () => {
    const rpc = withPostQuantumSigning(
      {
        submitInvokeTransaction: async () => {
          throw new Error("insufficient balance");
        },
      } as unknown as RuntimeRpc,
      signingDeps({ recorded: {} }),
      session(PASS),
    );
    await expect(rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x2"))).rejects.toThrow(
      "insufficient balance",
    );
  });
});

describe("the runtime post-quantum signer", () => {
  // A session whose unlock can be replaced: same phrase, new generation.
  const replaceable = () => {
    const state = { generation: 1, passphrase: PASS as string | null };
    return {
      session: {
        generation: () => state.generation,
        isUnlocked: () => state.passphrase !== null,
        peekPassphrase: () => state.passphrase,
      },
      state,
    };
  };
  const pqSignerOf = async (deps: PqSigningDeps, live: ReturnType<typeof replaceable>) => {
    const seen: Record<string, unknown>[] = [];
    const rpc = withPostQuantumSigning(
      {
        submitInvokeTransaction: async (value: Record<string, unknown>) => {
          seen.push(value);
          return { transactionHash: "0x9" };
        },
      } as unknown as RuntimeRpc,
      deps,
      live.session,
    );
    await rpc.submitInvokeTransaction(input(protectedId));
    return (seen[0]?.["pq"] as InvokeInput["pq"])?.signAccountHash;
  };

  test("refuses once the unlock the call started under is replaced", async () => {
    const live = replaceable();
    const sign = await pqSignerOf(signingDeps(), live);
    live.state.generation = 2;
    await expect(sign?.("0x5") as Promise<unknown>).rejects.toThrow("wallet locked");
  });

  test("discards a signature when the wallet locks while the vault signs", async () => {
    const live = replaceable();
    const deps = signingDeps({
      duringSign: () => {
        live.state.passphrase = null;
      },
    });
    const sign = await pqSignerOf(deps, live);
    await expect(sign?.("0x5") as Promise<unknown>).rejects.toThrow("wallet locked");
  });
});

describe("a turn-on in progress", () => {
  test("blocks every signing lane, while the turn-on's own signer goes through", async () => {
    const deps = signingDeps({ recorded: {} });
    const { rpc, seen } = harness(deps);
    // Its own signer: a distinct closure, as signerForContext makes per call.
    const own: InvokeInput = {
      ...input("SN_SEPOLIA:0x2"),
      signHash: async () => ({ r: "0x1", s: "0x2" }),
    } as unknown as InvokeInput;
    const release = (deps.locks as ReturnType<typeof createPqActivationLocks>).begin(
      "SN_SEPOLIA:0x2",
      own.signHash,
    );
    await expect(rpc.submitErc20Transfer(input("SN_SEPOLIA:0x2") as never)).rejects.toThrow(
      PQ_TURNING_ON,
    );
    await rpc.submitInvokeTransaction(own);
    expect(seen).toHaveLength(1);
    release();
  });
});

describe("protectedAccountSigner (SNIP-12 and SNIP-9)", () => {
  test("a protected account gets its full signer", async () => {
    const signer = await protectedAccountSigner(
      signingDeps(),
      accountFor(protectedId) as never,
      PASS,
    );
    expect(await signer?.("0x5")).toEqual(["1", "1", "0xr", "0xs"]);
  });

  test("bound to the caller's unlock session: a lock mid-approval returns no signature", async () => {
    let current = true;
    const signer = await protectedAccountSigner(
      signingDeps(),
      accountFor(protectedId) as never,
      PASS,
      () => current,
    );
    expect(await signer?.("0x5")).toEqual(["1", "1", "0xr", "0xs"]);
    current = false;
    await expect(signer?.("0x5")).rejects.toThrow("wallet locked");
  });

  test("a session that ends while the vault signs discards the signature", async () => {
    let current = true;
    const signer = await protectedAccountSigner(
      signingDeps({
        duringSign: () => {
          current = false;
        },
      }),
      accountFor(protectedId) as never,
      PASS,
      () => current,
    );
    await expect(signer?.("0x5")).rejects.toThrow("wallet locked");
  });

  test("an account upgraded elsewhere signs Stark now and is reconciled for the next signature", async () => {
    const chainReads: string[] = [];
    const deps = signingDeps({ chainProtected: true, chainReads, recorded: {} });
    const account = accountFor("SN_SEPOLIA:0x71") as never;
    // The off-chain signature is not delayed by the chain read.
    expect(await protectedAccountSigner(deps, account, PASS)).toBeNull();
    await Bun.sleep(0);
    expect(chainReads).toEqual(["0x71"]);
    expect(await (await protectedAccountSigner(deps, account, PASS))?.("0x5")).toEqual([
      "1",
      "1",
      "0xr",
      "0xs",
    ]);
  });

  test("any other account keeps its Stark signer", async () => {
    for (const account of [accountFor("SN_SEPOLIA:0x2"), accountFor(protectedId, "argent")]) {
      expect(await protectedAccountSigner(signingDeps(), account as never, PASS)).toBeNull();
    }
  });

  test("a turn-on in progress refuses rather than give a Stark signer", async () => {
    const deps = signingDeps({ recorded: {} });
    (deps.locks as ReturnType<typeof createPqActivationLocks>).begin("SN_SEPOLIA:0x2", {});
    await expect(
      protectedAccountSigner(deps, accountFor("SN_SEPOLIA:0x2") as never, PASS),
    ).rejects.toThrow(PQ_TURNING_ON);
  });
});
