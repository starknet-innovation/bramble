/**
 * The Sepolia live runs' retry and report (tools/vendor-dataset/sepolia-outcome.ts,
 * issue 1087). A funding transfer is retried at one pinned nonce, only while that
 * nonce has not moved, and a run that stopped early never tallies "0 fail".
 * Scripted reads only: nothing here touches a network.
 */
import { describe, expect, test } from "bun:test";
import {
  reportLines,
  retryWhileUnsent,
  type UnsentRetry,
} from "../../tools/vendor-dataset/sepolia-outcome";

/** A scripted chain: `sends` says what each attempt does to the nonce and the balance. */
const scripted = (
  sends: readonly ("refused" | "landed" | "lost-reply")[],
  overrides: Partial<UnsentRetry> = {},
) => {
  let nonce = 5n;
  let funded = false;
  let calls = 0;
  const signedAt: bigint[] = [];
  const retries: number[] = [];
  const input: UnsentRetry = {
    attempts: 3,
    done: async () => funded,
    nonce: async () => nonce,
    pause: async () => {},
    send: async (at) => {
      const outcome = sends[calls] ?? "landed";
      calls += 1;
      signedAt.push(at);
      if (outcome === "refused") throw new Error("RpcError: starknet_estimateFee refused");
      nonce += 1n;
      funded = true;
      if (outcome === "lost-reply") throw new Error("the reply was lost");
    },
    onRetry: (_error, attempt) => retries.push(attempt),
    ...overrides,
  };
  return { input, calls: () => calls, retries, signedAt };
};

describe("retryWhileUnsent", () => {
  test("a refused fee estimate is retried, and the run goes on", async () => {
    const run = scripted(["refused", "landed"]);
    await retryWhileUnsent(run.input);
    expect(run.calls()).toBe(2);
    expect(run.retries).toEqual([1]);
    expect(run.signedAt).toEqual([5n, 5n]);
  });

  test("it stops after the last attempt with that attempt's error", async () => {
    const run = scripted(["refused", "refused", "refused"]);
    await expect(retryWhileUnsent(run.input)).rejects.toThrow("starknet_estimateFee");
    expect(run.calls()).toBe(3);
  });

  test("every attempt signs at the nonce read before the first, so two cannot both land", async () => {
    let nonce = 5n;
    const signedAt: bigint[] = [];
    let landed = 0;
    const run = scripted([], {
      nonce: async () => nonce,
      send: async (at) => {
        signedAt.push(at);
        // The chain takes a transfer only at the account's next nonce.
        if (signedAt.length === 1) throw new Error("timed out waiting for the reply");
        if (at !== nonce) throw new Error("invalid transaction nonce");
        nonce += 1n;
        landed += 1;
      },
    });
    await retryWhileUnsent(run.input);
    expect(signedAt).toEqual([5n, 5n]);
    expect(landed).toBe(1);
  });

  test("a transfer whose reply was lost is not sent again", async () => {
    const run = scripted(["lost-reply"]);
    await retryWhileUnsent(run.input);
    expect(run.calls()).toBe(1);
    expect(run.retries).toEqual([]);
  });

  test("a last attempt whose reply was lost still counts once its transfer shows", async () => {
    const run = scripted(["refused", "lost-reply"], { attempts: 2 });
    await retryWhileUnsent(run.input);
    expect(run.calls()).toBe(2);
  });

  test("a moved nonce with nothing funded stops instead of sending again", async () => {
    let nonce = 0n;
    const run = scripted([], {
      nonce: async () => nonce,
      send: async () => {
        nonce += 1n;
        throw new Error("something else went out");
      },
    });
    await expect(retryWhileUnsent(run.input)).rejects.toThrow("something else went out");
    expect(run.retries).toEqual([]);
  });

  test("a nonce the node cannot read after a failure stops instead of sending again", async () => {
    let reads = 0;
    let sends = 0;
    const run = scripted([], {
      nonce: async () => {
        reads += 1;
        if (reads > 1) throw new Error("node down");
        return 0n;
      },
      send: async () => {
        sends += 1;
        throw new Error("refused");
      },
    });
    await expect(retryWhileUnsent(run.input)).rejects.toThrow("refused");
    expect(sends).toBe(1);
  });

  test("nothing is sent when the account already holds its float", async () => {
    const run = scripted([], { done: async () => true });
    await retryWhileUnsent(run.input);
    expect(run.calls()).toBe(0);
  });
});

describe("reportLines", () => {
  const verdicts = [
    { id: "D7", verdict: "pass", why: "asks for STRK" },
    { id: "D1", verdict: "skip", why: "not imported" },
  ] as const;

  test("a run that stopped early tallies a failure of its own", () => {
    const lines = reportLines(false, verdicts);
    expect(lines).toContain(
      'RUN fail: stopped before every check ran; see "verification failed" above',
    );
    expect(lines.at(-1)).toBe("\n1 pass · 1 fail · 1 skip");
  });

  test("a run that finished tallies only its verdicts", () => {
    const lines = reportLines(true, verdicts);
    expect(lines).toEqual([
      "D7 pass: asks for STRK",
      "D1 skip: not imported",
      "\n1 pass · 0 fail · 1 skip",
    ]);
  });
});
