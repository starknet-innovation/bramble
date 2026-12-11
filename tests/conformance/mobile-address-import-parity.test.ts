/**
 * The mobile core's import by address (wallet-core audit A15b, A15c), pinned by
 * `extension-address-import.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  ADDRESS_IMPORT_PARITY_FIXTURE_PATH,
  renderAddressImportParity,
} from "../../scripts/mobile-parity-address-import";

describe("mobile address import parity", () => {
  // A lookup with no match walks every index the scan reaches on both Argent ladders.
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(ADDRESS_IMPORT_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderAddressImportParity(),
    );
  }, 180_000);
});
