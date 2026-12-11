/**
 * The background's wallet reader forwards every post-quantum vault method
 * (issue 1140), and fails closed when the vault service is unavailable.
 */
import { describe, expect, test } from "bun:test";
import type { WalletVaultService } from "@bramble/vault/service";
import { createWalletReader } from "../../../apps/extension/src/background/accounts/wallet-reader";

// Issue 1140: every post-quantum vault method must reach the vault through the
// background's reader. A missing forward leaves the method undefined, and each
// quantum path then answers "unavailable" in the built extension only.
const PQ_METHODS = [
  "createPqAccount",
  "preparePqSigner",
  "previewPqAccount",
  "clearPqPending",
  "markPqPending",
  "readPqPending",
  "readPqState",
  "readPqSigners",
  "recordPqSigner",
  "signAccountHash",
] as const;

describe("wallet reader post-quantum forwarding", () => {
  test("forwards every post-quantum vault method with its input", async () => {
    const calls: [string, unknown][] = [];
    const service = Object.fromEntries(
      PQ_METHODS.map((name) => [
        name,
        async (input: unknown) => {
          calls.push([name, input]);
          return name;
        },
      ]),
    ) as unknown as WalletVaultService;
    const reader = createWalletReader(Promise.resolve(service));
    for (const name of PQ_METHODS) {
      const method = reader[name] as ((input: unknown) => Promise<unknown>) | undefined;
      expect(method).toBeDefined();
      expect(await method?.({ probe: name })).toBe(name);
    }
    expect(calls).toEqual(PQ_METHODS.map((name) => [name, { probe: name }]));
  });

  test("fails closed when the vault service is unavailable", async () => {
    const reader = createWalletReader(Promise.resolve(null));
    await expect(reader.signAccountHash?.({} as never)).rejects.toThrow("wallet unavailable");
  });
});
