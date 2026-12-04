/**
 * The signer guard (issue 1140): an own account the chain shows protected
 * with this phrase's key has its signer recorded before it signs, one
 * protected by another key is refused, and a broadcast turn-on blocks every
 * signature until the chain settles it (confirmed → recorded; reverted,
 * rejected or expired → unprotected again). An undeployed plain account is
 * unprotected; a chain that cannot be read refuses. Never Stark-only for a
 * protected account.
 */
import { describe, expect, test } from "bun:test";
import type { PqSignerRef } from "@bramble/wallet-model/post-quantum";
import {
  PQ_FOREIGN_KEY,
  PQ_PENDING_TTL_MS,
  PQ_TURNING_ON,
  PQ_UNCONFIRMED,
  type PqGuardDeps,
  requiredPqSigner,
} from "../../../apps/extension/src/background/accounts/pq-guard";

const PASS = "correct horse battery staple";
const OUR_KEY = ["0xa1", "0xa2"];
const TX = "0x77";

const account = {
  accountContractType: "openzeppelin",
  address: "0x1",
  classHash: "0x5678",
  derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" },
  id: "SN_SEPOLIA:0x1",
  networkId: "SN_SEPOLIA",
} as const;

type Chain = "protected" | "foreign" | "unprotected" | "unreadable" | "undeployed";

const world = (
  chain: Chain,
  options: {
    readonly pending?: boolean;
    readonly recorded?: PqSignerRef;
    readonly status?: string;
    readonly now?: number;
  } = {},
) => {
  const recorded: Record<string, PqSignerRef> = options.recorded
    ? { [account.id]: options.recorded }
    : {};
  const pending: Record<string, unknown> = options.pending
    ? {
        [account.id]: { mode: 1, publicKey: OUR_KEY, scheme: 1, since: 1_000, transactionHash: TX },
      }
    : {};
  const log: string[] = [];
  const deps: PqGuardDeps = {
    chain: async () => {
      log.push("chain");
      if (chain === "unreadable" || chain === "undeployed") throw new Error("contract not found");
      if (chain === "unprotected") return { key: [], state: { status: "unprotected" } };
      return {
        key: chain === "foreign" ? ["0xff", "0xfe"] : OUR_KEY,
        state: { mode: 1, scheme: 1, status: "protected" },
      };
    },
    now: () => options.now ?? 2_000,
    preferencesStore: { read: async () => ({}) as never },
    runtimeRpc: {
      getDeploymentStatus: async () => (chain === "undeployed" ? false : true),
      getTransactionStatuses: async () => ({
        [TX]: { status: options.status ?? "pending" },
      }),
    } as never,
    wallet: {
      clearPqPending: async ({ transactionHash }) => {
        log.push(`clear:${transactionHash}`);
        delete pending[account.id];
      },
      readPqPending: async () => pending as never,
      readPqSigners: async () => recorded,
      recordPqSigner: async ({ signer }) => {
        if (signer.publicKey.join() !== OUR_KEY.join()) throw new Error("mismatch");
        log.push(`record:${signer.origin}`);
        recorded[account.id] = signer;
        delete pending[account.id];
      },
    },
  };
  return { deps, log, pending, recorded };
};

const SLH: PqSignerRef = { mode: 1, origin: "upgraded", publicKey: OUR_KEY, scheme: 1 };

describe("settling an account's signer before it signs", () => {
  test("a recorded signer with nothing pending is used without reading the chain", async () => {
    const w = world("unreadable", { recorded: SLH });
    expect(await requiredPqSigner(w.deps, account, PASS)).toEqual(SLH);
    expect(w.log).toEqual([]);
  });

  test("protected on chain with this phrase's key but unrecorded: recorded, then used", async () => {
    const w = world("protected");
    expect(await requiredPqSigner(w.deps, account, PASS)).toEqual(SLH);
    expect(w.log).toEqual(["chain", "record:upgraded"]);
    expect(w.recorded[account.id]).toEqual(SLH);
  });

  test("protected by a key this wallet doesn't hold: refused, never Stark-only", async () => {
    await expect(requiredPqSigner(world("foreign").deps, account, PASS)).rejects.toThrow(
      PQ_FOREIGN_KEY,
    );
  });

  test("unprotected and undeployed plain accounts sign as before", async () => {
    expect(await requiredPqSigner(world("unprotected").deps, account, PASS)).toBeNull();
    expect(await requiredPqSigner(world("undeployed").deps, account, PASS)).toBeNull();
  });

  test("a chain that cannot be read refuses", async () => {
    await expect(requiredPqSigner(world("unreadable").deps, account, PASS)).rejects.toThrow(
      PQ_UNCONFIRMED,
    );
  });

  test("Mainnet and other families never read the chain", async () => {
    const w = world("unreadable");
    expect(await requiredPqSigner(w.deps, { ...account, networkId: "SN_MAIN" }, PASS)).toBeNull();
    expect(
      await requiredPqSigner(w.deps, { ...account, accountContractType: "argent" }, PASS),
    ).toBeNull();
    expect(w.log).toEqual([]);
  });
});

describe("a broadcast turn-on", () => {
  test("blocks every signature while the chain doesn't show it yet", async () => {
    const w = world("unprotected", { pending: true });
    await expect(requiredPqSigner(w.deps, account, PASS)).rejects.toThrow(PQ_TURNING_ON);
    expect(w.pending[account.id]).toBeDefined();
  });

  test("confirmed on chain: the signer is recorded and the pending state settled", async () => {
    const w = world("protected", { pending: true });
    expect(await requiredPqSigner(w.deps, account, PASS)).toEqual(SLH);
    expect(w.pending[account.id]).toBeUndefined();
  });

  test("reverted or rejected: back to unprotected", async () => {
    for (const status of ["reverted", "rejected"]) {
      const w = world("unprotected", { pending: true, status });
      expect(await requiredPqSigner(w.deps, account, PASS)).toBeNull();
      expect(w.log).toContain(`clear:${TX}`);
    }
  });

  test("never accepted within the window: dropped", async () => {
    const w = world("unprotected", { now: 1_000 + PQ_PENDING_TTL_MS + 1, pending: true });
    expect(await requiredPqSigner(w.deps, account, PASS)).toBeNull();
    expect(w.pending[account.id]).toBeUndefined();
  });

  test("a status that can't be read keeps it blocking", async () => {
    const w = world("unprotected", { pending: true });
    const deps = {
      ...w.deps,
      runtimeRpc: {
        getDeploymentStatus: async () => true,
        getTransactionStatuses: async () => {
          throw new Error("rpc down");
        },
      } as never,
    };
    await expect(requiredPqSigner(deps, account, PASS)).rejects.toThrow(PQ_TURNING_ON);
  });
});
