/**
 * The mobile core's sponsored account deployment (wallet-core audit A17), pinned by
 * `extension-sponsored-deploy.jsonl`: which classes are sponsored, the relay's requests and how
 * each answer is judged, the attempt store and its hold, and the offer and submission handlers.
 * This fails when the committed fixture is no longer what the extension's code produces: re-run
 * `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  renderSponsoredDeployParity,
  SPONSORED_DEPLOY_PARITY_FIXTURE_PATH,
} from "../../scripts/mobile-parity-sponsored-deploy";

describe("mobile sponsored deploy parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(SPONSORED_DEPLOY_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderSponsoredDeployParity(),
    );
  });
});
