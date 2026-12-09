/**
 * The signing policy (issue 1140): an account with nothing recorded signs
 * Stark with no chain read; a recorded signer is used as is; a pending or
 * starting turn-on blocks until the chain settles it (protected with the
 * pending key → recorded; reverted or rejected → dropped). Age never settles
 * it. Settlement is compare-and-set and re-decides; reconciliation records
 * only this phrase's key.
 */
import { describe, expect, test } from "bun:test";
import type { PqSignerRef } from "@bramble/wallet-model/post-quantum";
import { createPqActivationLocks } from "../../../apps/extension/src/background/accounts/pq-activation-lock";
import {
  PQ_NOT_CONFIRMED_YET,
  PQ_PENDING_TTL_MS,
  PQ_TURNING_ON,
  PQ_UNCONFIRMED,
  type PqGuardDeps,
  reconcileProtected,
  signingPolicy,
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

type Chain = "protected" | "foreign" | "unprotected" | "unreadable";

const world = (
  chain: Chain,
  options: {
    readonly pending?: boolean;
    readonly recorded?: PqSignerRef;
    readonly status?: string;
    readonly found?: boolean;
    readonly now?: number;
  } = {},
) => {
  const recorded: Record<string, PqSignerRef> = options.recorded
    ? { [account.id]: options.recorded }
    : {};
  const pending: Record<string, { readonly transactionHash: string } & Record<string, unknown>> =
    options.pending
      ? {
          [account.id]: {
            mode: 1,
            publicKey: OUR_KEY,
            scheme: 1,
            since: 1_000,
            transactionHash: TX,
          },
        }
      : {};
  const log: string[] = [];
  const locks = createPqActivationLocks();
  const deps: PqGuardDeps = {
    chain: async () => {
      log.push("chain");
      if (chain === "unreadable") throw new Error("fetch failed");
      if (chain === "unprotected") return { key: [], state: { status: "unprotected" } };
      return {
        key: chain === "foreign" ? ["0xff", "0xfe"] : OUR_KEY,
        state: { mode: 1, scheme: 1, status: "protected" },
      };
    },
    locks,
    now: () => options.now ?? 2_000,
    preferencesStore: { read: async () => ({}) as never },
    runtimeRpc: {
      getTransactionStatuses: async () => {
        log.push("status");
        return {
          [TX]: {
            ...(options.found === undefined ? {} : { found: options.found }),
            status: options.status ?? "pending",
          },
        };
      },
    } as never,
    wallet: {
      clearPqPending: async ({ transactionHash }) => {
        log.push(`clear:${transactionHash}`);
        if (pending[account.id]?.transactionHash !== transactionHash) return false;
        delete pending[account.id];
        return true;
      },
      readPqState: async () => ({
        ...(recorded[account.id] ? { signer: recorded[account.id] } : {}),
        ...(pending[account.id] ? { pending: pending[account.id] as never } : {}),
      }),
      recordPqSigner: async ({ pendingHash, signer }) => {
        if (signer.publicKey.join() !== OUR_KEY.join()) throw new Error("mismatch");
        const current = pending[account.id];
        if (current && current.transactionHash !== pendingHash) return false;
        log.push(`record:${signer.origin}`);
        recorded[account.id] = signer;
        delete pending[account.id];
        return true;
      },
    },
  };
  return { deps, locks, log, pending, recorded };
};

const SLH: PqSignerRef = { mode: 1, origin: "upgraded", publicKey: OUR_KEY, scheme: 1 };

describe("the signing policy", () => {
  test("nothing recorded, nothing pending: Stark, and the chain is never read", async () => {
    // Even a chain that cannot be read costs an ordinary account nothing.
    const w = world("unreadable");
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({ generation: 0, kind: "stark" });
    expect(w.log).toEqual([]);
  });

  test("a recorded signer with nothing pending is used without reading the chain", async () => {
    const w = world("unreadable", { recorded: SLH });
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({ kind: "pq", signer: SLH });
    expect(w.log).toEqual([]);
  });

  test("an account this wallet cannot protect is Stark, whatever the vault says", async () => {
    const ledger = { ...account, derivation: { ...account.derivation, kind: "ledger" } } as never;
    expect((await signingPolicy(world("protected").deps, ledger, PASS)).kind).toBe("stark");
  });

  test("a turn-on that is starting blocks, and the generation moves", async () => {
    const w = world("unprotected");
    const release = w.locks.begin(account.id, {});
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_TURNING_ON,
    });
    release();
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({ generation: 1, kind: "stark" });
  });
});

describe("settling a pending turn-on", () => {
  test("the chain shows the pending key: recorded under compare-and-set, then used", async () => {
    const w = world("protected", { pending: true });
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({ kind: "pq", signer: SLH });
    expect(w.log).toEqual(["chain", "record:upgraded"]);
    expect(w.pending).toEqual({});
  });

  test("the chain shows another key: blocked, nothing recorded", async () => {
    const w = world("foreign", { pending: true });
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_UNCONFIRMED,
    });
    expect(w.recorded).toEqual({});
  });

  test("not on chain yet: blocked while it may still land", async () => {
    const w = world("unprotected", { pending: true });
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_TURNING_ON,
    });
    expect(w.pending[account.id]).toBeDefined();
  });

  test("age alone never drops it: an old one asks to try later", async () => {
    const w = world("unprotected", { now: 1_000 + PQ_PENDING_TTL_MS + 1, pending: true });
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_NOT_CONFIRMED_YET,
    });
    expect(w.pending[account.id]).toBeDefined();
  });

  test("an old turn-on the node positively does not know is dropped: it can never land", async () => {
    const w = world("unprotected", {
      found: false,
      now: 1_000 + PQ_PENDING_TTL_MS + 1,
      pending: true,
    });
    expect((await signingPolicy(w.deps, account, PASS)).kind).toBe("stark");
    expect(w.log).toContain(`clear:${TX}`);
    expect(w.pending).toEqual({});
  });

  test("a not-found hash is kept while young, or when the node does know it", async () => {
    const young = world("unprotected", { found: false, pending: true });
    expect((await signingPolicy(young.deps, account, PASS)).kind).toBe("blocked");
    expect(young.pending[account.id]).toBeDefined();
    const known = world("unprotected", {
      found: true,
      now: 1_000 + PQ_PENDING_TTL_MS + 1,
      pending: true,
    });
    expect(await signingPolicy(known.deps, account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_NOT_CONFIRMED_YET,
    });
    expect(known.pending[account.id]).toBeDefined();
  });

  test("an old not-found hash on a chain that shows protection is recorded, not dropped", async () => {
    const w = world("protected", {
      found: false,
      now: 1_000 + PQ_PENDING_TTL_MS + 1,
      pending: true,
    });
    expect((await signingPolicy(w.deps, account, PASS)).kind).toBe("pq");
    expect(w.log).not.toContain(`clear:${TX}`);
  });

  for (const status of ["reverted", "rejected"]) {
    test(`a ${status} turn-on is dropped and the account signs Stark again`, async () => {
      const w = world("unprotected", { pending: true, status });
      expect((await signingPolicy(w.deps, account, PASS)).kind).toBe("stark");
      expect(w.log).toContain(`clear:${TX}`);
      expect(w.pending).toEqual({});
    });
  }

  test("an unreadable chain keeps it blocked, never unprotected", async () => {
    const w = world("unreadable", { pending: true, status: "reverted" });
    expect(await signingPolicy(w.deps, account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_UNCONFIRMED,
    });
    expect(w.pending[account.id]).toBeDefined();
  });

  test("a settlement that loses to a newer turn-on re-decides from a fresh snapshot", async () => {
    const w = world("protected", { pending: true });
    let swapped = false;
    const racing: PqGuardDeps = {
      ...w.deps,
      wallet: {
        ...w.deps.wallet,
        recordPqSigner: async (input) => {
          if (!swapped) {
            // A newer turn-on replaced the record between read and write.
            swapped = true;
            const current = w.pending[account.id];
            if (current) w.pending[account.id] = { ...current, transactionHash: "0x88" };
          }
          return (await w.deps.wallet.recordPqSigner?.(input)) ?? false;
        },
      },
    };
    const policy = await signingPolicy(racing, account, PASS);
    // The first write lost; the second decision settles the newer record.
    expect(policy).toEqual({ kind: "pq", signer: SLH });
    expect(w.log.filter((entry) => entry === "chain")).toHaveLength(2);
  });
});

describe("reconciling an account the chain shows protected", () => {
  test("this phrase's key: recorded, and true", async () => {
    const w = world("protected");
    expect(await reconcileProtected(w.deps, account, PASS)).toBe(true);
    expect(w.recorded[account.id]).toEqual(SLH);
  });

  test("another key, an unprotected account or an unreadable chain: false, nothing recorded", async () => {
    for (const chain of ["foreign", "unprotected", "unreadable"] as const) {
      const w = world(chain);
      expect(await reconcileProtected(w.deps, account, PASS)).toBe(false);
      expect(w.recorded).toEqual({});
    }
  });

  test("a pending turn-on is never overridden by a reconcile", async () => {
    const w = world("protected", { pending: true });
    expect(await reconcileProtected(w.deps, account, PASS)).toBe(false);
    expect(w.pending[account.id]).toBeDefined();
  });
});
