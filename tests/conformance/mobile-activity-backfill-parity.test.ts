/**
 * The mobile core's slow-pass receipt-fee backfill (wallet-core audit A13), pinned by
 * `extension-activity-backfill.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  ACTIVITY_BACKFILL_PARITY_FIXTURE_PATH,
  renderActivityBackfillParity,
} from "../../scripts/mobile-parity-activity-backfill";

describe("mobile activity backfill parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(ACTIVITY_BACKFILL_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderActivityBackfillParity(),
    );
  });
});
