/**
 * The mobile core's gasless charged fee (wallet-core audit A21), pinned by
 * `extension-gasless-charged.jsonl`: what a confirmed gasless transaction's receipt proves it
 * charged, and how reconciliation records it on the row. This fails when the committed fixture is
 * no longer what the extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  GASLESS_CHARGED_PARITY_FIXTURE_PATH,
  renderGaslessChargedParity,
} from "../../scripts/mobile-parity-gasless-charged";

describe("mobile gasless charged parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(GASLESS_CHARGED_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderGaslessChargedParity(),
    );
  });
});
