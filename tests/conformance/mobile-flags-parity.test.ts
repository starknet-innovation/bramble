/**
 * The mobile core's remote feature flags (wallet-core audit A16), pinned by
 * `extension-flags.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  FLAGS_PARITY_FIXTURE_PATH,
  renderFlagsParity,
} from "../../scripts/mobile-parity-flags/index";

describe("mobile feature flag parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(FLAGS_PARITY_FIXTURE_PATH, "utf8")).toBe(await renderFlagsParity());
  });
});
