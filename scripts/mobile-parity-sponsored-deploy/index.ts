/**
 * Sponsored account deployment from the extension's own code (issues 431/706), for the mobile
 * core's port (wallet-core audit A17): the Starknet Foundation pays a new account's deploy fee
 * through the wallet gateway's SNIP-29 relay (`fee_mode: sponsored`, a `deploy` transaction the
 * user does not sign). Blocks, in order:
 *
 * - `classes`, `deployments`, `data`, `wire` (`wire.ts`): which classes and constructors are
 *   sponsored, the deployment data, the exact requests, how a relay answer is classified, and the
 *   quote and broadcast judges;
 * - `refusalWindow`, `store`, `hold` (`store.ts`): the attempt store and its hold;
 * - `offer` (`offer.ts`) and `submit` (`submit.ts`): the two background handlers, scenario by
 *   scenario, over the shared sponsored-deploy harness.
 *
 * Accounts are keyed by the published parity phrase's first Sepolia public key; the relay is
 * the harness's test URL, and nothing here reaches the live gateway. `bun run mobile:parity`
 * writes the fixture; the drift test fails when the extension's code changes it.
 */
import { computeOffers } from "./offer";
import { computeStoreBlocks } from "./store";
import { computeSubmits } from "./submit";
import { computeClientBlocks } from "./wire";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const SPONSORED_DEPLOY_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-sponsored-deploy.jsonl";

/** One JSON line per case, `{"block": <block>, ...}`, so the formatter never reflows it. */
export const renderSponsoredDeployParity = async (): Promise<string> => {
  const blocks: readonly (readonly [string, readonly object[]])[] = [
    ...(await computeClientBlocks()),
    ...(await computeStoreBlocks()),
    ["offer", await computeOffers()],
    ["submit", await computeSubmits()],
  ];
  return blocks
    .flatMap(([block, cases]) => cases.map((item) => `${JSON.stringify({ block, ...item })}\n`))
    .join("");
};
