/**
 * Removing a guardian or Braavos 2FA, and Home's signability read (wallet-core audit A14), pinned
 * by `extension-account-recovery.jsonl`. This fails when the committed fixture is no longer what
 * the extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  ACCOUNT_RECOVERY_FIXTURE_PATH,
  renderAccountRecoveryParity,
} from "../../scripts/mobile-parity-account-recovery";

describe("mobile account recovery parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(ACCOUNT_RECOVERY_FIXTURE_PATH, "utf8")).toBe(
      await renderAccountRecoveryParity(),
    );
  });
});
