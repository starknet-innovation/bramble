/**
 * Display-name changes for a watched Argent multisig. The message is
 * extension-page only, changes nothing but the name, and an empty name clears it.
 */
import { describe, expect, test } from "bun:test";
import {
  HARNESS_KEYS,
  HARNESS_MULTISIG_ID,
  harnessAccountA,
  harnessContentSender,
  harnessExtensionSender,
  makeMultisigHarness,
} from "../../support/multisig-harness";

describe("Argent multisig rename", () => {
  test("renames and clears the watched account without touching its other fields", async () => {
    const { handler, multisigStore } = await makeMultisigHarness();
    const before = await multisigStore.listMultisigs();
    const original = before.find((record) => record.id === HARNESS_MULTISIG_ID);
    if (!original) throw new Error("harness multisig missing");

    await expect(
      handler(
        { multisigId: HARNESS_MULTISIG_ID, name: "Payroll", type: "wallet.renameMultisig" },
        harnessExtensionSender,
      ),
    ).resolves.toEqual({ ok: true });
    expect(await multisigStore.listMultisigs()).toContainEqual({ ...original, name: "Payroll" });

    await expect(
      handler(
        { multisigId: HARNESS_MULTISIG_ID, type: "wallet.renameMultisig" },
        harnessExtensionSender,
      ),
    ).resolves.toEqual({ ok: true });
    expect(
      (await multisigStore.listMultisigs()).find((record) => record.id === original.id),
    ).toEqual(original);
  });

  test("rejects a bad name, an unknown account, and a page sender", async () => {
    const { handler, multisigStore } = await makeMultisigHarness();
    const before = await multisigStore.listMultisigs();

    await expect(
      handler(
        { multisigId: HARNESS_MULTISIG_ID, name: "", type: "wallet.renameMultisig" },
        harnessExtensionSender,
      ),
    ).resolves.toEqual({ error: "invalid Argent multisig rename request" });
    await expect(
      handler(
        { multisigId: "SN_MAIN:0x123", name: "Payroll", type: "wallet.renameMultisig" },
        harnessExtensionSender,
      ),
    ).resolves.toEqual({ error: "Argent multisig not found" });
    await expect(
      handler(
        { multisigId: HARNESS_MULTISIG_ID, name: "Payroll", type: "wallet.renameMultisig" },
        harnessContentSender,
      ),
    ).resolves.toEqual({ error: "privileged sender required" });
    expect(await multisigStore.listMultisigs()).toEqual(before);
  });

  test("a rename made after the deployment review survives the deployment", async () => {
    const harness = await makeMultisigHarness({
      getConfig() {
        throw new Error("20: Contract not found: undefined");
      },
    });
    await harness.multisigStore.removeMultisig(HARNESS_MULTISIG_ID);
    const address = HARNESS_MULTISIG_ID.split(":")[1] ?? "";
    const reviewed = await harness.handler(
      {
        expectedAddress: address,
        name: "Treasury",
        networkId: "SN_MAIN",
        salt: "0x0",
        signerAccountId: harnessAccountA.id,
        signerPublicKeys: HARNESS_KEYS,
        threshold: 2,
        type: "wallet.reviewArgentMultisigDeployment",
      },
      harnessExtensionSender,
    );
    const review = (reviewed as { readonly deploymentReview: Record<string, unknown> })
      .deploymentReview;
    expect(review["name"]).toBe("Treasury");
    const named = async (): Promise<string | undefined> =>
      (await harness.multisigStore.listMultisigs()).find(
        (record) => record.id === HARNESS_MULTISIG_ID,
      )?.name;
    expect(await named()).toBe("Treasury");

    await expect(
      harness.handler(
        { multisigId: HARNESS_MULTISIG_ID, name: "Ops", type: "wallet.renameMultisig" },
        harnessExtensionSender,
      ),
    ).resolves.toEqual({ ok: true });
    await expect(
      harness.handler({ review, type: "wallet.deployArgentMultisig" }, harnessExtensionSender),
    ).resolves.toMatchObject({ ok: true, transactionHash: "0x7cd" });
    expect(await named()).toBe("Ops");
    expect(harness.deploymentSubmitCount()).toBe(1);
  });
});
