/**
 * A multisig refresh's stale-intent lookups and the `SignerLinked` read (wallet-core audits A20
 * and A8), pinned by `extension-multisig-refresh.jsonl`. This fails when the committed fixture is
 * no longer what the extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  MULTISIG_REFRESH_FIXTURE_PATH,
  renderMultisigRefreshParity,
} from "../../scripts/mobile-parity-multisig-refresh";

describe("mobile multisig refresh parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(MULTISIG_REFRESH_FIXTURE_PATH, "utf8")).toBe(
      await renderMultisigRefreshParity(),
    );
  });
});
