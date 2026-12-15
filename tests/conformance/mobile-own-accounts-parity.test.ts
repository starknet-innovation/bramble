/**
 * The mobile core's own-account import (wallet-core audit A15), pinned by
 * `extension-own-accounts.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  OWN_ACCOUNTS_PARITY_FIXTURE_PATH,
  renderOwnAccountsParity,
} from "../../scripts/mobile-parity-own-accounts";

describe("mobile own accounts parity", () => {
  // Rendering takes about 3 s under CI coverage, too close to the 5 s default.
  test(
    "the committed fixture is what the extension computes today",
    async () => {
      expect(await readFile(OWN_ACCOUNTS_PARITY_FIXTURE_PATH, "utf8")).toBe(
        await renderOwnAccountsParity(),
      );
    },
    60_000,
  );
});
