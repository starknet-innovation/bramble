/**
 * The `submit` block: `wallet.deployAccountSponsored` (`submitSponsoredAccountDeployment`) through
 * the background's handler, one scenario per branch: the route, the reservation against an
 * earlier attempt, the stored attempt, the chain read, the quote, the broadcast, a broadcast
 * refusal re-read against the chain, and the Activity row. Each line has the response, the
 * methods the relay was asked, the store's value and the Activity rows after.
 */
import { handleDeployAccountSponsored } from "../../apps/extension/src/background/accounts/deploy-account-ops";
import { accountOf, ENTRIES, NOW, QUOTE_FAILURES, type Scenario, scenarioDeps } from "./offer";
import { ACCEPTED, ARGENT, BRAAVOS, LOST, OZ, refusal, rpcReply } from "./shared";

const SCENARIOS: readonly Scenario[] = [
  { execute: [ACCEPTED], name: "accepted" },
  { account: ARGENT, execute: [ACCEPTED], name: "Argent 0.4.0 accepted" },
  { account: BRAAVOS, name: "a class the sponsor does not take" },
  { name: "sponsorship off for the network", relayOff: true },
  {
    account: { ...OZ, address: ARGENT.address, id: `SN_SEPOLIA:${ARGENT.address}` },
    name: "deployment data that cannot reproduce the address",
  },
  { balance: "100000", execute: [ACCEPTED], name: "a balance that covers the fee (not re-read)" },
  { chain: "deployed", entries: ENTRIES.held, name: "an attempt in its hold, now deployed" },
  { entries: ENTRIES.held, name: "an attempt in its hold" },
  { chain: "fails", entries: ENTRIES.held, name: "an attempt in its hold, chain unreadable" },
  { entries: ENTRIES.mayLand, name: "an attempt after its hold" },
  { entries: ENTRIES.refused, name: "a refusal inside its window" },
  { entries: ENTRIES.refusalOver, execute: [ACCEPTED], name: "a refusal whose window is over" },
  { entries: ENTRIES.full, name: "a full store" },
  { entries: "unreadable", name: "an unreadable store" },
  { name: "the attempt cannot be stored", writeFails: true },
  { chain: "deployed", name: "the chain shows it deployed" },
  { chain: "fails", name: "the chain cannot say" },
  { chain: "mismatch", name: "another class at the address" },
  { name: "quote refused: budget", now: NOW, quote: refusal("sponsorship_budget_exhausted", 403) },
  {
    name: "quote refused: attempted this hour",
    quote: refusal("sponsored_deploy_already_attempted", 429),
  },
  { name: "quote refused: another reason", quote: refusal("rate_limited", 429) },
  ...QUOTE_FAILURES.filter(([name]) => name !== "a clean refusal").map(([name, quote]) => ({
    name: `quote: ${name}`,
    quote,
  })),
  { execute: [LOST], name: "broadcast: a 5xx" },
  { execute: [{ throws: true }], name: "broadcast: the transport fails" },
  { execute: [rpcReply({ result: {} })], name: "broadcast: a result without a hash" },
  { execute: [rpcReply({ result: { transaction_hash: "0x0" } })], name: "broadcast: a zero hash" },
  {
    chainAfterExecute: "deployed",
    execute: [refusal("account_already_deployed", 409)],
    name: "broadcast refused, the chain shows it deployed",
  },
  {
    execute: [refusal("account_already_deployed", 409)],
    name: "broadcast refused, still undeployed",
  },
  {
    chainAfterExecute: "fails",
    execute: [refusal("sponsored_deploy_already_attempted", 429)],
    name: "broadcast refused (attempted), the chain cannot say",
  },
  { execute: [refusal("sponsorship_budget_exhausted", 403)], name: "broadcast refused: budget" },
  { execute: [ACCEPTED], locksDuringQuote: true, name: "the wallet locks while the quote is out" },
  {
    execute: [ACCEPTED],
    name: "the relay's hash is another account's row",
    rows: [{ accountId: "SN_SEPOLIA:0x1", hash: "0x05ab" }],
  },
  { activityFails: true, execute: [ACCEPTED], name: "the activity log cannot record the hash" },
];

export const computeSubmits = async (): Promise<readonly object[]> => {
  const cases: object[] = [];
  for (const scenario of SCENARIOS) {
    const { after, deps } = await scenarioDeps(scenario);
    const response = await handleDeployAccountSponsored(deps, {
      type: "wallet.deployAccountSponsored",
    });
    cases.push({ ...scenario, ...accountOf(scenario), response, ...(await after()) });
  }
  return cases;
};
