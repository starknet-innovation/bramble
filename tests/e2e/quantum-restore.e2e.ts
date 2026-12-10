/**
 * Restoring a quantum-protected account with the `pq.accounts` flag on (issue
 * 1140), through the built extension against a stubbed Mainnet node
 * (`./pq-chain.ts`).
 *
 * The phrase's own account is first protected for real in one wallet, so the
 * node holds the post-quantum key this phrase derives. A fresh wallet then
 * restores the phrase:
 *
 * - both Foundation endpoints agree: the account comes back protected ("On"),
 *   and its next send carries the post-quantum signature;
 * - they disagree: the restore is refused ("Search again") and no wallet is
 *   written.
 */
import { OPENZEPPELIN_ACCOUNT_CLASS_HASH } from "@bramble/wallet-model/accounts";
import { PQ_MODE_HYBRID, PQ_SCHEME_SLH_DSA } from "@bramble/wallet-model/post-quantum";
import { type LoadedExtension, launchExtension } from "./extension-fixture";
import { createPqChain, type PqChain, signatureLayout } from "./pq-chain";
import { expect, sendOneStrk, test } from "./pq-fixtures";
import { EXPECTED_IMPORT_ACCOUNT } from "./test-wallet";
import {
  IMPORT_MNEMONIC,
  importWalletFromPhrase,
  RECOVERY_SCAN_TIMEOUT_MS,
  sendRuntimeMessage,
  VAULT_PASSPHRASE,
} from "./wallet-helpers";

// The Foundation endpoint that is not the wallet's own gateway; restore needs
// both to agree.
const FOUNDATION_NODE = "mainnet.nodes.starknet.org";

// Protects the phrase's own account in `extension`, as Settings would.
const protectOwnAccount = async (extension: LoadedExtension, chain: PqChain): Promise<void> => {
  await chain.route(extension.context);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await importWalletFromPhrase(sidepanel, IMPORT_MNEMONIC);
  const prepared = await sendRuntimeMessage<{
    readonly quantumPreparation: { readonly id: string };
  }>(sidepanel, { scheme: PQ_SCHEME_SLH_DSA, type: "wallet.quantumPrepare" });
  expect(
    await sendRuntimeMessage(sidepanel, {
      preparationId: prepared?.quantumPreparation.id,
      type: "wallet.quantumExecute",
    }),
  ).toMatchObject({ ok: true });
  expect(chain.account(EXPECTED_IMPORT_ACCOUNT)?.pq?.scheme).toBe(PQ_SCHEME_SLH_DSA);
};

// Runs the first-run phrase restore in a fresh wallet up to the found account.
const restoreUpToPick = async (extension: LoadedExtension, chain: PqChain) => {
  await chain.route(extension.context);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  const onboarding = await extension.context.newPage();
  await onboarding.goto(new URL("onboarding.html", sidepanel.url()).toString());
  await onboarding.getByRole("button", { name: "Add an existing wallet" }).click();
  await onboarding.getByRole("button", { name: "Recovery phrase" }).click();
  await onboarding.locator('input[name="import-word-0"]').fill(IMPORT_MNEMONIC);
  await onboarding.getByRole("button", { name: "Continue" }).click();
  await onboarding.locator('input[name="vaultPassphrase"]').fill(VAULT_PASSPHRASE);
  await onboarding.locator('input[name="vaultPassphraseConfirm"]').fill(VAULT_PASSPHRASE);
  await onboarding.getByRole("button", { name: "Find my accounts" }).click();
  await expect(onboarding.locator("#recovery-scan-status")).toContainText("Search complete", {
    timeout: RECOVERY_SCAN_TIMEOUT_MS,
  });
  // The deployed account is found and picked on its own.
  const found = onboarding.locator('[data-recovery-group="openzeppelin"] input[type="checkbox"]');
  await expect(found).toHaveCount(1);
  await expect(found).toBeChecked();
  return { onboarding, sidepanel };
};

test("a restore both Foundation endpoints agree on brings the account back protected", async ({
  extension,
  pqBuild,
}) => {
  test.setTimeout(180_000);
  const chain = createPqChain({
    [EXPECTED_IMPORT_ACCOUNT]: { classHash: OPENZEPPELIN_ACCOUNT_CLASS_HASH, nonce: 1n },
  });
  await protectOwnAccount(extension, chain);

  const restored = await launchExtension({ extensionPath: pqBuild.path });
  try {
    const { onboarding, sidepanel } = await restoreUpToPick(restored, chain);
    await onboarding.getByRole("button", { name: "Restore selected accounts" }).click();
    await expect.poll(() => onboarding.isClosed(), { timeout: 15_000 }).toBe(true);
    await sidepanel.reload();
    expect(await sendRuntimeMessage(sidepanel, { type: "wallet.quantumStatus" })).toEqual({
      ok: true,
      quantum: { kind: "on", scheme: PQ_SCHEME_SLH_DSA },
    });
    const sent = await sendOneStrk(sidepanel, "0x123");
    const send = chain.submissions.at(-1);
    expect(sent?.transactionHash).toBe(send?.hash);
    expect(signatureLayout(send)).toEqual({
      mode: PQ_MODE_HYBRID,
      scheme: PQ_SCHEME_SLH_DSA,
    });
  } finally {
    await restored.close();
  }
});

test("a restore the Foundation endpoints disagree on is refused and writes nothing", async ({
  extension,
  pqBuild,
}) => {
  test.setTimeout(180_000);
  const chain = createPqChain({
    [EXPECTED_IMPORT_ACCOUNT]: { classHash: OPENZEPPELIN_ACCOUNT_CLASS_HASH, nonce: 1n },
  });
  await protectOwnAccount(extension, chain);
  // One endpoint still answers the account as it was before protection.
  chain.diverge(FOUNDATION_NODE, EXPECTED_IMPORT_ACCOUNT, {
    classHash: OPENZEPPELIN_ACCOUNT_CLASS_HASH,
    nonce: 1n,
  });

  const restored = await launchExtension({ extensionPath: pqBuild.path });
  try {
    const { onboarding, sidepanel } = await restoreUpToPick(restored, chain);
    await onboarding.getByRole("button", { name: "Restore selected accounts" }).click();
    await expect(onboarding.locator("#recovery-accounts-result")).toHaveText(
      "This quantum-protected account changed. Search again.",
      { timeout: 30_000 },
    );
    expect(onboarding.isClosed()).toBe(false);
    expect(await sendRuntimeMessage(sidepanel, { type: "wallet.status" })).toMatchObject({
      hasVault: false,
    });
  } finally {
    await restored.close();
  }
});
