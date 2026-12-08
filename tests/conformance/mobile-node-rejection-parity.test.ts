/**
 * The mobile core's reading of a node's own refusal (wallet-core audit A12), pinned by
 * `extension-node-rejection.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  NODE_REJECTION_PARITY_FIXTURE_PATH,
  renderNodeRejectionParity,
} from "../../scripts/mobile-parity-node-rejection";

describe("mobile node rejection parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(NODE_REJECTION_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderNodeRejectionParity(),
    );
  });
});
