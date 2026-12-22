/**
 * A multisig refresh (wallet-core audits A20 and A8), from the extension's own code, for
 * wallet-core's `refresh_multisig`, `send::multisig_stale` and `MultisigSignerRead`:
 *
 * - `setup` (one line): G5's 2-of-3 Sepolia multisig record and its members' public keys and
 *   GUIDs, the wallet every `recover` case runs in (see `../mobile-parity-multisig-import/shared.ts`);
 * - `recover`: `wallet.refreshMultisig` through the background's handler, which looks up each
 *   fully signed stale intent's hash (`recoverStaleIntentsFor`): found accepted or received,
 *   reverted (and a second refresh that does not look again), rejected with the nonce unchanged
 *   or moved, not found, a node error and an unreachable node for one of two, a short stale
 *   intent and a ready one still at the current nonce (the nonce is read; neither hash is
 *   looked up), a short open intent whose nonce moved (accepted hash becomes submitted; one
 *   not-found stays open), and two in one refresh (see `./recover.ts`);
 * - `signers`: `getArgentMultisigSignerPublicKeys`, the `SignerLinked` read, over pages with a
 *   Stark key, a webauthn signer, an outsider and a continuation, its refusals, and a re-pin
 *   after "Block not found" (see `./signers.ts`).
 *
 * Every JSON-RPC request goes to a canned node and is recorded with the reply fed; signatures are
 * Krusty's RFC-6979 over keys of the published E2E phrase, so every run is identical.
 * `bun run mobile:parity` writes it; `tests/conformance/mobile-multisig-refresh-parity.test.ts`
 * fails on drift.
 */
import { loadSetup } from "../mobile-parity-multisig-import/shared";
import { computeRecoveries } from "./recover";
import { computeSignerReads } from "./signers";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const MULTISIG_REFRESH_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-multisig-refresh.jsonl";

/** The fixture text, one JSON object per line, `{"block": <block>, "name": .., ...}`. */
export const renderMultisigRefreshParity = async (): Promise<string> => {
  const setup = await loadSetup();
  const header = {
    name: "the multisig every case reads",
    record: setup.record,
    signers: setup.signers.map(({ privateKey: _secret, ...signer }) => signer),
  };
  const blocks: readonly (readonly [string, readonly object[]])[] = [
    ["setup", [header]],
    ["recover", await computeRecoveries(setup)],
    ["signers", await computeSignerReads(setup)],
  ];
  return blocks
    .flatMap(([block, cases]) => cases.map((item) => `${JSON.stringify({ block, ...item })}\n`))
    .join("");
};
