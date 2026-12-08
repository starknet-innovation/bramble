/**
 * Import by address (issue 398) from the extension's own code, for the mobile core's port
 * (wallet-core audit A15b and A15c). Blocks, one JSON line per case:
 *
 * - `read`: `getAccountOwner` over a fake node, each request as sent (`read.ts`);
 * - `sources`, `verdict`: the two-source proof `readOwner` and `recordClassHash` (`proof.ts`);
 * - `find`, `write`: the background's handler end to end (`flows.ts`, `find.ts`).
 *
 * `bun run mobile:parity` writes it; the drift test fails when the extension's code changes it.
 * Every key is the published parity phrase's; every pasted address and other owner key is made
 * up.
 */
import { computeFind, computeWrite } from "./find";
import { computeSources, computeVerdicts } from "./proof";
import { computeReads } from "./read";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const ADDRESS_IMPORT_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-address-import.jsonl";

/** The fixture text, one JSON object per line. */
export const renderAddressImportParity = async (): Promise<string> => {
  const blocks: readonly (readonly [string, readonly object[]])[] = [
    ["read", await computeReads()],
    ["sources", await computeSources()],
    ["verdict", await computeVerdicts()],
    ["find", await computeFind()],
    ["write", await computeWrite()],
  ];
  return blocks
    .flatMap(([block, rows]) => rows.map((row) => `${JSON.stringify({ block, ...row })}\n`))
    .join("");
};
