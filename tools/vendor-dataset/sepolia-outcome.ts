/**
 * How the Sepolia live runs (verify-sepolia-sends.ts, verify-sepolia-deploys.ts)
 * survive a flaky public node and report a run that stopped (issue 1087): the
 * deploy run funds its throwaway accounts from the bank before any check, and
 * one refused fee estimate there stopped the whole run while its tally still
 * read "0 fail". Nothing here touches a network; the caller passes the reads
 * and the transfer.
 */

/** What `retryWhileUnsent` needs from its caller. */
export type UnsentRetry = {
  /** Attempts in all, the first included. */
  readonly attempts: number;
  /** True when what the transfer makes is already there (pre-confirmed counts). */
  readonly done: () => Promise<boolean>;
  /** The sender's nonce, pre-confirmed included; throws when the node cannot say. */
  readonly nonce: () => Promise<bigint>;
  readonly pause: () => Promise<void>;
  /** Signs and sends the transfer at exactly `nonce`. */
  readonly send: (nonce: bigint) => Promise<void>;
  readonly onRetry?: (error: unknown, attempt: number) => void;
};

/**
 * Sends the transfer at most `attempts` times, every attempt at the nonce read
 * before the first, so an earlier attempt that surfaces late and a retry
 * cannot both land. After any failure, the last included, it pauses and stops
 * (with no error) when `done` holds; it retries only when attempts remain and
 * the nonce was read again and has not moved, and otherwise stops with the
 * attempt's error.
 */
export async function retryWhileUnsent(input: UnsentRetry): Promise<void> {
  if (await input.done()) return;
  const nonce = await input.nonce();
  for (let attempt = 1; ; attempt += 1) {
    try {
      await input.send(nonce);
      return;
    } catch (error) {
      await input.pause();
      if (await input.done().catch(() => false)) return;
      if (attempt >= input.attempts) throw error;
      if ((await input.nonce().catch(() => null)) !== nonce) throw error;
      input.onRetry?.(error, attempt);
    }
  }
}

/** One check's outcome, as the report prints it. */
export type Verdict = {
  readonly id: string;
  readonly verdict: "pass" | "fail" | "skip";
  readonly why: string;
};

/**
 * The report's lines: every verdict, then the tally. A run that stopped early
 * (`ok` false) counts as a failure of its own, so the tally never reads
 * "0 fail" for a run that exits non-zero.
 */
export const reportLines = (ok: boolean, verdicts: readonly Verdict[]): string[] => {
  const all: Verdict[] = ok
    ? [...verdicts]
    : [
        ...verdicts,
        {
          id: "RUN",
          verdict: "fail",
          why: 'stopped before every check ran; see "verification failed" above',
        },
      ];
  const count = (verdict: Verdict["verdict"]): number =>
    all.filter((v) => v.verdict === verdict).length;
  return [
    ...all.map((v) => `${v.id} ${v.verdict}: ${v.why}`),
    `\n${count("pass")} pass · ${count("fail")} fail · ${count("skip")} skip`,
  ];
};
