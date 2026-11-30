/**
 * Display-name changes for a watched Argent multisig. The message is
 * extension-page only, changes nothing but the name, and an empty name clears it.
 */
import { describe, expect, test } from "bun:test";
import {
  HARNESS_MULTISIG_ID,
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
});
