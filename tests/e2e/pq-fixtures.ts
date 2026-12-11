/**
 * Fixtures for the Quantum protection suites (issue 1140): the built extension
 * with `pq.accounts` bundled on (see `./flagged-build.ts`), built once per
 * worker and loaded on a fresh profile per test.
 */
import { test as base, expect, type Page } from "@playwright/test";
import { type LoadedExtension, launchExtension } from "./extension-fixture";
import { type FlaggedBuild, flaggedBuild } from "./flagged-build";
import { sendRuntimeMessage } from "./wallet-helpers";

type PqFixtures = { readonly extension: LoadedExtension };
type PqWorkerFixtures = { readonly pqBuild: FlaggedBuild };

export const test = base.extend<PqFixtures, PqWorkerFixtures>({
  extension: async ({ pqBuild }, use) => {
    const extension = await launchExtension({ extensionPath: pqBuild.path });
    try {
      await use(extension);
    } finally {
      await extension.close();
    }
  },
  pqBuild: [
    async ({ browserName: _browserName }, use) => {
      const build = await flaggedBuild(["pq.accounts"]);
      try {
        await use(build);
      } finally {
        await build.remove();
      }
    },
    { scope: "worker" },
  ],
});

export { expect };

/**
 * Sends 1 STRK from the active account through the Send screen's own
 * messages: a review, then the send held to the reviewed fee. Resolves the
 * background's answer.
 */
export const sendOneStrk = async (
  page: Page,
  recipient: string,
): Promise<{ readonly transactionHash?: string } | undefined> => {
  const balances = await sendRuntimeMessage<{
    readonly accountId: string;
    readonly balances: readonly { readonly id: string; readonly symbol: string }[];
  }>(page, { type: "wallet.getBalances" });
  const transfer = {
    accountId: balances?.accountId,
    amount: "1",
    recipient,
    speed: "standard",
    tokenId: balances?.balances.find((balance) => balance.symbol === "STRK")?.id,
  };
  const review = await sendRuntimeMessage<{ readonly review: { readonly fee: unknown } }>(page, {
    ...transfer,
    type: "wallet.reviewTransfer",
  });
  expect(review?.review.fee).toBeTruthy();
  return sendRuntimeMessage(page, {
    ...transfer,
    reviewedFee: review?.review.fee,
    type: "wallet.transfer",
  });
};
