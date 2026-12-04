/**
 * Quantum protection messages (issue 1140): malformed requests are refused
 * before any vault or chain access, and an execute without a live
 * preparation asks for a new review instead of signing anything.
 */
import { describe, expect, test } from "bun:test";
import { handleQuantumOps } from "../../../apps/extension/src/background/accounts/quantum-ops";
import { createQuantumPreparations } from "../../../apps/extension/src/background/accounts/quantum-preparations";

const deps = { quantumPreparations: createQuantumPreparations() } as never;

describe("handleQuantumOps", () => {
  test("ignores other message types", async () => {
    expect(await handleQuantumOps(deps, "wallet.status", { type: "wallet.status" })).toBeNull();
  });

  test("refuses malformed requests", async () => {
    const invalid = { error: "invalid quantum protection request" };
    expect(
      await handleQuantumOps(deps, "wallet.quantumStatus", {
        extra: 1,
        type: "wallet.quantumStatus",
      }),
    ).toEqual(invalid);
    expect(
      await handleQuantumOps(deps, "wallet.quantumPrepare", {
        scheme: 3,
        type: "wallet.quantumPrepare",
      }),
    ).toEqual(invalid);
    expect(
      await handleQuantumOps(deps, "wallet.quantumExecute", { type: "wallet.quantumExecute" }),
    ).toEqual(invalid);
  });

  test("an execute with no preparation asks for a new review", async () => {
    expect(
      await handleQuantumOps(deps, "wallet.quantumExecute", {
        preparationId: "SN_SEPOLIA:0x1:1",
        type: "wallet.quantumExecute",
      }),
    ).toEqual({ error: "Review quantum protection again." });
  });
});
