/**
 * How the mobile core answers a site's STRK20 requests (wallet-core audit A19), pinned by
 * `extension-strk20-requests.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  renderStrk20RequestsParity,
  STRK20_REQUESTS_PARITY_FIXTURE_PATH,
} from "../../scripts/mobile-strk20-requests";

describe("mobile STRK20 site request parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(STRK20_REQUESTS_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderStrk20RequestsParity(),
    );
  });
});
