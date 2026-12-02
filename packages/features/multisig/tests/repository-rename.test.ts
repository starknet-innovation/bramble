/**
 * Display-name changes on a watched Argent multisig. Only `name` moves, an
 * empty name clears it, and a later import that omits the name keeps the rename.
 */
import { describe, expect, test } from "bun:test";
import { MULTISIG_LIMITS } from "@bramble/multisig/chain";
import { type ArgentMultisigRecord, memoryMultisigStore } from "@bramble/multisig/repository";
import {
  ARGENT_MULTISIG_CONTRACT,
  argentMultisigAddress,
  argentSignerGuid,
} from "@bramble/starknet/account-contracts";
import { ec } from "starknet";

const PUBLIC_A = `0x${ec.starkCurve.getStarkKey("0x123").replace(/^0x/, "")}`;
const PUBLIC_B = `0x${ec.starkCurve.getStarkKey("0x456").replace(/^0x/, "")}`;
const CONFIG = {
  signerPublicKeys: [PUBLIC_A, PUBLIC_B].sort((left, right) =>
    BigInt(argentSignerGuid(left)) < BigInt(argentSignerGuid(right)) ? -1 : 1,
  ),
  threshold: 2,
};
const ADDRESS = argentMultisigAddress(CONFIG, "0x0");
const record: ArgentMultisigRecord = {
  accountContractType: "argent-multisig",
  address: ADDRESS,
  classHash: ARGENT_MULTISIG_CONTRACT.classHash,
  currentConfig: CONFIG,
  deployment: { salt: "0x0", ...CONFIG },
  id: `SN_MAIN:${ADDRESS}`,
  networkId: "SN_MAIN",
};

describe("Argent multisig rename", () => {
  test("renames one account and leaves every other field in place", async () => {
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);

    expect(await registry.renameMultisig(record.id, "Payroll")).toBe("stored");

    expect(await registry.listMultisigs()).toEqual([{ ...record, name: "Payroll" }]);
  });

  test("clears a name when the next one is empty", async () => {
    const registry = memoryMultisigStore();
    await registry.upsertMultisig({ ...record, name: "Payroll" });

    expect(await registry.renameMultisig(record.id, undefined)).toBe("stored");
    expect(await registry.listMultisigs()).toEqual([record]);
    expect(await registry.renameMultisig(record.id, "")).toBe("stored");
    expect((await registry.listMultisigs())[0]?.name).toBeUndefined();
  });

  test("refuses an unknown id or a name the record would reject, and writes nothing", async () => {
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);

    expect(await registry.renameMultisig("SN_MAIN:0x123", "Payroll")).toBe("invalid");
    expect(await registry.renameMultisig(record.id, ` ${"Payroll"}`)).toBe("invalid");
    expect(
      await registry.renameMultisig(record.id, "x".repeat(MULTISIG_LIMITS.nameLength + 1)),
    ).toBe("invalid");
    expect(await registry.listMultisigs()).toEqual([record]);
  });

  test("rolls the previous name back when authorization lapses during the write", async () => {
    const registry = memoryMultisigStore();
    await registry.upsertMultisig({ ...record, name: "Payroll" });
    let checks = 0;

    expect(await registry.renameMultisig(record.id, "Treasury", () => ++checks < 3)).toBe(
      "unauthorized",
    );
    expect(await registry.listMultisigs()).toEqual([{ ...record, name: "Payroll" }]);
  });

  test("keeps a renamed value when the account is imported again without a name", async () => {
    const registry = memoryMultisigStore();
    await registry.upsertMultisig({ ...record, name: "Setup" });
    expect(await registry.renameMultisig(record.id, "Payroll")).toBe("stored");

    expect(await registry.upsertMultisig(record)).toBe("stored");

    expect(await registry.listMultisigs()).toEqual([{ ...record, name: "Payroll" }]);
  });
});
