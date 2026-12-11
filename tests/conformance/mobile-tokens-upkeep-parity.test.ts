/**
 * The mobile core's token removal and curated held-token scan (wallet-core audit A11), pinned by
 * `extension-tokens-upkeep.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  renderTokensUpkeepParity,
  TOKENS_UPKEEP_PARITY_FIXTURE_PATH,
} from "../../scripts/mobile-parity-tokens-upkeep";

describe("mobile token upkeep parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(TOKENS_UPKEEP_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderTokensUpkeepParity(),
    );
  });
});
