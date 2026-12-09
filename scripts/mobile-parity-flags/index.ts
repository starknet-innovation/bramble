/**
 * Remote feature flags (wallet-core audit A16), from the extension's own code, for the mobile
 * core's port (`wallet-core`'s `flags`, `bramble-core`'s `FeatureFlags`). One JSON object per
 * line, its `block` naming the kind:
 *
 * - `catalog`: the build's constants (`BUNDLED_FLAGS`, `TRUSTED_FLAG_KEYS`, the URL, channel,
 *   refresh spacing and byte cap).
 * - `canonical`, `base64url`, `keys`, `verify`: see `verify.ts`.
 * - `bucket`, `draw`, `evaluate`: see `evaluate.ts`.
 * - `client`: see `client.ts`.
 *
 * The publisher keys are the fixture's own (`publisher.ts`): their seeds never leave the script,
 * and no bundled key signs anything here. `bun run mobile:parity` writes it; `bun run check`
 * fails on drift.
 */
import {
  BUNDLED_FLAGS,
  FEATURE_FLAG_CHANNEL,
  FEATURE_FLAG_URL,
  TRUSTED_FLAG_KEYS,
} from "@bramble/flags/catalog";
import { MAX_FLAG_DOCUMENT_BYTES } from "@bramble/flags/contract";
import { FEATURE_FLAG_REFRESH_MS } from "../../apps/extension/src/background/flags/feature-flag-client";
import { clientRows } from "./client";
import { bucketRows, drawRows, evaluateRows } from "./evaluate";
import { publisher } from "./publisher";
import { encodingRows, keyRows, verifyRows } from "./verify";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const FLAGS_PARITY_FIXTURE_PATH = "mobile/core/tests/fixtures/extension-flags.jsonl";

/** The fixture's text. */
export const renderFlagsParity = async (): Promise<string> => {
  const main = await publisher("flags-test", "main");
  const other = await publisher("flags-other", "other");
  const rows = [
    {
      block: "catalog",
      bundled: BUNDLED_FLAGS,
      channel: FEATURE_FLAG_CHANNEL,
      maxDocumentBytes: MAX_FLAG_DOCUMENT_BYTES,
      refreshMs: FEATURE_FLAG_REFRESH_MS,
      trustedKeys: TRUSTED_FLAG_KEYS,
      url: FEATURE_FLAG_URL,
    },
    ...encodingRows(),
    ...(await keyRows(main)),
    ...(await verifyRows(main, other)),
    ...bucketRows(),
    ...drawRows(),
    ...evaluateRows(),
    ...(await clientRows(main)),
  ];
  return `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
};
