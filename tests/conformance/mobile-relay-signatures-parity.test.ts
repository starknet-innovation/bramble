/**
 * The mobile core's relay-signature log and status reads (wallet-core audit A18), pinned by
 * `extension-relay-signatures.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  RELAY_SIGNATURES_PARITY_FIXTURE_PATH,
  renderRelaySignaturesParity,
} from "../../scripts/mobile-parity-relay-signatures";

describe("mobile relay signatures parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(RELAY_SIGNATURES_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderRelaySignaturesParity(),
    );
  });
});
