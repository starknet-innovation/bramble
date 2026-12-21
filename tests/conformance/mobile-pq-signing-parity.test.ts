/**
 * The mobile core's post-quantum account signing (wallet-core P18), pinned by
 * `extension-pq-signing.jsonl`. This fails when the committed fixture is no longer what the
 * extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  PQ_SIGNING_PARITY_FIXTURE_PATH,
  renderPqSigningParity,
} from "../../scripts/mobile-parity-pq-signing";

describe("mobile post-quantum signing parity", () => {
  // Eight vaults at the production KDF cost and four SLH-DSA signatures: about 10-40 s.
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(PQ_SIGNING_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderPqSigningParity(),
    );
  }, 180_000);
});
