/**
 * Writes the privacy fixture the mobile core and apps are tested against
 * (`mobile/core/tests/fixtures/extension-privacy-*.json`): viewing keys from the extension's Krusty
 * path, discovery and pool reads recorded from its official-SDK adapter, its privacy gates and
 * copy, and the Swift/Kotlin copy tables rendered from that copy. Invoked by
 * `bun run mobile:parity`; `bun run check` fails when a committed file drifts.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  PRIVACY_COPY_KOTLIN_PATH,
  PRIVACY_COPY_SWIFT_PATH,
  renderPrivacyCopy,
} from "./mobile-privacy-copy";
import { computePrivacyFixture, PRIVACY_FIXTURE_PATHS } from "./mobile-privacy-fixture";
import { renderStrk20Activity, STRK20_ACTIVITY_PATH } from "./mobile-strk20-activity";
import { renderStrk20Invoke, STRK20_INVOKE_PATH } from "./mobile-strk20-invoke";
import { renderStrk20Jobs, STRK20_JOBS_PATH } from "./mobile-strk20-jobs";
import { renderStrk20Multisig, STRK20_MULTISIG_PATH } from "./mobile-strk20-multisig";
import { renderStrk20Prepare, STRK20_PREPARE_PATH } from "./mobile-strk20-prepare";
import { computeStrk20Primitives, STRK20_PRIMITIVES_PATH } from "./mobile-strk20-primitives";
import { renderStrk20Relay, STRK20_RELAY_PATH } from "./mobile-strk20-relay";
import { computeStrk20Shadow, STRK20_SHADOW_PATH } from "./mobile-strk20-shadow";
import { renderStrk20ShadowOps, STRK20_SHADOW_OPS_PATH } from "./mobile-strk20-shadow-ops";
import { renderStrk20TypedRelay, STRK20_TYPED_RELAY_PATH } from "./mobile-strk20-typed-relay";

const parts = await computePrivacyFixture();
for (const [path, part] of parts) {
  await writeFile(path, `${JSON.stringify(part, null, 2)}\n`);
}
// The STRK20 port's primitives (wallet-core #182), from the pinned SDK itself.
await writeFile(
  STRK20_PRIMITIVES_PATH,
  `${JSON.stringify(await computeStrk20Primitives(), null, 2)}\n`,
);
await writeFile(STRK20_SHADOW_PATH, `${JSON.stringify(await computeStrk20Shadow(), null, 2)}\n`);
// And the Shadow accounts view's balance read and sweep, through the background router.
await writeFile(STRK20_SHADOW_OPS_PATH, await renderStrk20ShadowOps());
// And its job transcripts, through the extension's proof path.
await writeFile(STRK20_JOBS_PATH, await renderStrk20Jobs());
// And the proof-bearing INVOKE it sends, through the extension's submit path.
await writeFile(STRK20_INVOKE_PATH, await renderStrk20Invoke());
await writeFile(STRK20_PREPARE_PATH, await renderStrk20Prepare());
await writeFile(STRK20_RELAY_PATH, await renderStrk20Relay());
// And the activity rows its background records for each operation (wallet-core #262).
await writeFile(STRK20_ACTIVITY_PATH, await renderStrk20Activity());
// And the multisig relay rounds, through the background router.
await writeFile(STRK20_MULTISIG_PATH, await renderStrk20Multisig());
// And the typed-data relay authorization (wallet-core step 4c).
await writeFile(STRK20_TYPED_RELAY_PATH, await renderStrk20TypedRelay());
const copyDocument = parts.get(PRIVACY_FIXTURE_PATHS.copy) as {
  readonly copy: Parameters<typeof renderPrivacyCopy>[0];
};
const copy = renderPrivacyCopy(copyDocument.copy);
for (const [path, text] of [
  [PRIVACY_COPY_SWIFT_PATH, copy.swift],
  [PRIVACY_COPY_KOTLIN_PATH, copy.kotlin],
] as const) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}
// Biome owns JSON style in this repository; the drift test compares the fixture as parsed data.
const formatted = Bun.spawnSync([
  "bunx",
  "biome",
  "format",
  "--write",
  ...parts.keys(),
  STRK20_PRIMITIVES_PATH,
  STRK20_SHADOW_PATH,
]);
if (formatted.exitCode !== 0) throw new Error("biome could not format the privacy fixture");
console.log(
  `wrote ${[...parts.keys(), STRK20_PRIMITIVES_PATH, STRK20_SHADOW_PATH, STRK20_SHADOW_OPS_PATH, STRK20_JOBS_PATH, STRK20_INVOKE_PATH, STRK20_PREPARE_PATH, STRK20_MULTISIG_PATH, STRK20_TYPED_RELAY_PATH, STRK20_RELAY_PATH, STRK20_ACTIVITY_PATH, PRIVACY_COPY_SWIFT_PATH, PRIVACY_COPY_KOTLIN_PATH].join(", ")}`,
);
