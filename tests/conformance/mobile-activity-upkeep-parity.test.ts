/**
 * The mobile core's activity upkeep (wallet-core audit A13b and A13c), pinned by
 * `extension-activity-upkeep.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  ACTIVITY_UPKEEP_PARITY_FIXTURE_PATH,
  renderActivityUpkeepParity,
} from "../../scripts/mobile-parity-activity-upkeep";

describe("mobile activity upkeep parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(ACTIVITY_UPKEEP_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderActivityUpkeepParity(),
    );
  });
});
