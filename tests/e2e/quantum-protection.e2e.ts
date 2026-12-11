/**
 * Quantum protection with the `pq.accounts` flag on (issue 1140), through the
 * built extension against a stubbed Mainnet node (`./pq-chain.ts`).
 *
 * - The flag-on copy is the only difference: `dist/` keeps the screen hidden.
 * - Creating a protected account reaches its fee review, and the deployment it
 *   sends carries the post-quantum signature its constructor names.
 * - Turning protection on for this phrase's own OpenZeppelin account reviews a
 *   fee, sends the upgrade, and shows "On" only once the chain reports the new
 *   class and scheme; a Send from it then signs with the long post-quantum
 *   signature, never a bare Stark `[r, s]`.
 */

import { OPENZEPPELIN_ACCOUNT_CLASS_HASH } from "@bramble/wallet-model/accounts";
import {
  PQ_MODE_HYBRID,
  PQ_SCHEME_FALCON,
  PQ_SCHEME_SLH_DSA,
  pqAccountClassHash,
} from "@bramble/wallet-model/post-quantum";
import type { Page } from "@playwright/test";
import { distPath, launchExtension } from "./extension-fixture";
import { createPqChain, type PqChain, signatureLayout } from "./pq-chain";
import { expect, sendOneStrk, test } from "./pq-fixtures";
import { EXPECTED_IMPORT_ACCOUNT } from "./test-wallet";
import { IMPORT_MNEMONIC, importWalletFromPhrase, sendRuntimeMessage } from "./wallet-helpers";

const PQ_CLASS = pqAccountClassHash("SN_MAIN") as string;
const RECIPIENT = "0x123";

// The phrase's own account, deployed on the plain OpenZeppelin class.
const ownAccountChain = (): PqChain =>
  createPqChain({
    [EXPECTED_IMPORT_ACCOUNT]: { classHash: OPENZEPPELIN_ACCOUNT_CLASS_HASH, nonce: 1n },
  });

const openQuantumProtection = async (sidepanel: Page): Promise<void> => {
  await sidepanel.locator('nav [data-view="settings"]').first().click();
  await sidepanel.locator('[data-view="quantum-protection"]').first().click();
  await expect(sidepanel.getByRole("heading", { name: "Quantum protection" })).toBeVisible();
};

const walletReady = async (sidepanel: Page, chain: PqChain): Promise<void> => {
  await sidepanel.setViewportSize({ height: 700, width: 360 });
  await chain.route(sidepanel.context());
  await importWalletFromPhrase(sidepanel, IMPORT_MNEMONIC);
};

test("the flagged copy is the only build that shows Quantum protection", async ({ extension }) => {
  const flagged = await extension.openExtensionPage("sidepanel.html");
  expect(await sendRuntimeMessage(flagged, { type: "wallet.featureFlags" })).toMatchObject({
    flags: { "pq.accounts": true },
    source: "bundled",
  });
  const shipped = await launchExtension({ extensionPath: distPath });
  try {
    const page = await shipped.openExtensionPage("sidepanel.html");
    expect(await sendRuntimeMessage(page, { type: "wallet.featureFlags" })).toMatchObject({
      flags: { "pq.accounts": false },
    });
  } finally {
    await shipped.close();
  }
});

test("a new protected account reviews its fee and deploys with a post-quantum signature", async ({
  extension,
}) => {
  test.setTimeout(120_000);
  const chain = ownAccountChain();
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await walletReady(sidepanel, chain);
  await openQuantumProtection(sidepanel);

  await sidepanel.locator(`[data-quantum-scheme="${PQ_SCHEME_FALCON}"]`).click();
  await sidepanel.getByRole("button", { name: "Create protected account" }).click();
  await expect(sidepanel.getByRole("heading", { name: "Deploy account" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(sidepanel.getByText(/Maximum network fee: [\d.]+ STRK/)).toBeVisible();
  expect(chain.submissions).toEqual([]);

  await sidepanel.getByRole("button", { name: "Deploy", exact: true }).click();
  await expect(sidepanel.getByText("Account deployed")).toBeVisible({ timeout: 60_000 });
  const [deployment] = chain.submissions;
  expect(chain.submissions).toHaveLength(1);
  expect(deployment?.type).toBe("DEPLOY_ACCOUNT");
  expect(signatureLayout(deployment)).toEqual({
    mode: PQ_MODE_HYBRID,
    scheme: PQ_SCHEME_FALCON,
  });
  // The node now holds the account on the post-quantum class, Falcon, hybrid.
  expect(chain.account(deployment?.sender ?? "0x0")).toMatchObject({
    classHash: `0x${BigInt(PQ_CLASS).toString(16)}`,
    pq: { mode: PQ_MODE_HYBRID, scheme: PQ_SCHEME_FALCON },
  });
});

test("turning protection on shows On from the chain, then Send signs post-quantum", async ({
  extension,
}) => {
  test.setTimeout(120_000);
  const chain = ownAccountChain();
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await walletReady(sidepanel, chain);
  await openQuantumProtection(sidepanel);

  await sidepanel.locator(`[data-quantum-scheme="${PQ_SCHEME_SLH_DSA}"]`).click();
  await sidepanel.getByRole("button", { name: "Turn on" }).click();
  await expect(sidepanel.getByText(/Estimated fee: [\d.]+ STRK/)).toBeVisible({ timeout: 30_000 });
  expect(chain.submissions).toEqual([]);
  await sidepanel.getByRole("button", { name: "Turn on" }).click();
  await expect(sidepanel.getByText("On · Hash-based (SLH-DSA)")).toBeVisible({ timeout: 30_000 });

  // The turn-on itself is the account's last Stark-signed transaction: it
  // upgrades the class and installs the signer the chain now reports.
  const [turnOn] = chain.submissions;
  expect(turnOn?.signature).toHaveLength(2);
  expect(chain.account(EXPECTED_IMPORT_ACCOUNT)).toMatchObject({
    classHash: `0x${BigInt(PQ_CLASS).toString(16)}`,
    pq: { mode: PQ_MODE_HYBRID, scheme: PQ_SCHEME_SLH_DSA },
  });

  const sent = await sendOneStrk(sidepanel, RECIPIENT);
  const send = chain.submissions[1];
  expect(sent?.transactionHash).toBe(send?.hash);
  expect(signatureLayout(send)).toEqual({
    mode: PQ_MODE_HYBRID,
    scheme: PQ_SCHEME_SLH_DSA,
  });
});
