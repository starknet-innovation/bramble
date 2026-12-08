/**
 * The `poisoning` lines of the STRK20 invoke vectors: a dapp's private-invoke request read by
 * the extension's `readStrk20ActionRequest`, then judged by `poisonedStrk20ActionFlags` (the
 * queued card's flag, `strk20-ops.ts`) and `refusePoisonedStrk20Actions` (the refusal re-applied
 * before the proof, `strk20-approval-execution.ts`), against one saved contact and the default
 * tracked tokens. Cases: a shadow call granting a lookalike of the contact (`approve`,
 * `set_approval_for_all`), the revoke of that grant on a tracked token, a flat invoke carrying the
 * lookalike as a felt, and a flat invoke with placeholders and the exact contact.
 */
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { readStrk20ActionRequest } from "@bramble/wallet-protocol/strk20";
import {
  poisonedStrk20ActionFlags,
  refusePoisonedStrk20Actions,
} from "../apps/extension/src/background/privacy/strk20-recipient-policy";
import {
  ACCOUNT,
  CONTACT,
  CONTACT_TWIN,
  ETH,
  NFT,
  trackedTokens,
  UNKNOWN,
} from "./mobile-parity-calls/shared";

const NETWORK = "SN_MAIN" as const;
const shadow = (entryPoint: string, contract: string, calldata: string[]) => ({
  calls: [{ calldata, contract_address: contract, entry_point: entryPoint }],
  collect_policy: { type: "all" },
  dapp_name: "checkout",
  nonce: "0x0",
  type: "shadow_account_invoke",
});

const CASES: readonly { id: string; actions: unknown[] }[] = [
  {
    actions: [shadow("approve", ETH, [CONTACT_TWIN, "0x64", "0x0"])],
    id: "shadow-approve-lookalike",
  },
  {
    actions: [shadow("set_approval_for_all", NFT, [CONTACT_TWIN, "0x1"])],
    id: "shadow-operator-lookalike",
  },
  {
    actions: [shadow("approve", ETH, [CONTACT_TWIN, "0x0", "0x0"])],
    id: "shadow-revoke-lookalike-tracked",
  },
  {
    actions: [{ calldata: ["0x5", CONTACT_TWIN], contract: UNKNOWN, type: "invoke" }],
    id: "flat-lookalike-felt",
  },
  {
    actions: [
      { amount: "OPEN", recipient: CONTACT, token: ETH, type: "transfer" },
      {
        calldata: [CONTACT, "0x5", `${"$"}{poolAddress}`, `${"$"}{openNoteIds[0]}`],
        contract: UNKNOWN,
        type: "invoke",
      },
    ],
    id: "flat-placeholders-exact-contact",
  },
];

/** Every poisoning case, one line each. */
export const renderStrk20Poisoning = () => {
  const account = { address: ACCOUNT, networkId: NETWORK } as AccountRef;
  const addressBook = [{ address: CONTACT, label: "Contact", networkId: NETWORK }];
  const tokens = trackedTokens(NETWORK);
  const preferences = { addressBook, tokens } as never;
  return CASES.map(({ actions, id }) => {
    const request = readStrk20ActionRequest(actions);
    if (request?.kind !== "actions") throw new Error(`${id}: the extension refused the request`);
    return {
      kind: "poisoning",
      id,
      source: "extension:poisonedStrk20ActionFlags+refusePoisonedStrk20Actions",
      networkId: NETWORK,
      account: ACCOUNT,
      addressBook: addressBook.map((entry) => entry.address),
      tokens,
      params: { actions },
      flags: poisonedStrk20ActionFlags(account, preferences, request.actions),
      refusal: refusePoisonedStrk20Actions(account, preferences, request.actions)?.error ?? null,
    };
  });
};
