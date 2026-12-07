/**
 * The mobile core's reading of the wallet gateway's coded refusal of a broadcast (wallet-core
 * audit A3), pinned by `extension-gateway-refusal.jsonl`. This fails when the committed fixture is
 * no longer what the extension's code produces: re-run `bun run mobile:parity`.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  GATEWAY_REFUSAL_PARITY_FIXTURE_PATH,
  renderGatewayRefusalParity,
} from "../../scripts/mobile-parity-gateway-refusal";

describe("mobile gateway refusal parity", () => {
  test("the committed fixture is what the extension computes today", async () => {
    expect(await readFile(GATEWAY_REFUSAL_PARITY_FIXTURE_PATH, "utf8")).toBe(
      await renderGatewayRefusalParity(),
    );
  });
});
