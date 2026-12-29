/**
 * The extension's multisig intent-card copy (`review.multisig.{card,technical,action,note,stale,change}.*`,
 * the approval counts and the signature-paste form in `review-steps-multisig.ts`, and the card's
 * delete, fee-update and signature-import toasts in `multisig.ts`), rendered for the mobile intent card
 * so neither app restates a signing sentence. These are approval/review text pinned by
 * `tests/i18n/review-pins.ts`; `{signed}` and `{threshold}` are filled in by the apps exactly as
 * the side panel's `t()` fills them.
 *
 * Not here, by design: the card's call summaries and risk lines, which come from the Rust core
 * (`MultisigIntentReview`) and are shown verbatim.
 */
// Not a package export: the English catalog, read here only to pin the mobile copy to it.

import { redactStrk20Calldata } from "@bramble/privacy/multisig-strk20-redaction";
import {
  reviewMultisigStrk20Calls,
  reviewMultisigStrk20Relay,
} from "@bramble/privacy/multisig-strk20-review";
import { addressText } from "@bramble/wallet-model/networks";
import {
  compileActionsCalldata,
  deposit,
  encNote,
  setViewingKey,
  useNote,
  withdraw,
} from "../../packages/features/privacy/tests/support/multisig-callset";
import { multisigMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/multisig";
import { multisigProposeMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/multisig-propose";
import { multisigSetupMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/multisig-setup";
import { multisigSignerMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/multisig-signers";
import { reviewStepsMultisigMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/review-steps-multisig";
import { HEADER, sorted } from "./shared";

/** Repository-relative path of the iOS multisig card copy table. */
export const MULTISIG_COPY_SWIFT_PATH =
  "mobile/ios/Bramble/Screens/Multisig/MultisigCopy.generated.swift";
/** Repository-relative path of the Android multisig card copy table. */
export const MULTISIG_COPY_KOTLIN_PATH =
  "mobile/android/app/src/main/java/org/bramble/wallet/coordination/MultisigCopy.generated.kt";

const PREFIXES = [
  "review.multisig.card.",
  "review.multisig.technical.",
  // The intent card's actions (#990): the stale card's fee update, removal, a pasted signature,
  // and the decoded signer change.
  "review.multisig.action.",
  "review.multisig.note.",
  "review.multisig.stale.",
  "review.multisig.change.",
] as const;
const SINGLES = [
  "review.multisig.approvalsOne",
  "review.multisig.approvalsMany",
  "review.multisig.freshApprovalsOne",
  "review.multisig.freshApprovalsMany",
  "review.multisig.collab.addTitle",
  "review.multisig.collab.addHint",
  "review.multisig.collab.fragment",
  "review.multisig.collab.verifyAdd",
  "multisig.intents.delete",
  "multisig.intents.confirmDelete",
  "multisig.intents.tapAgain",
  "multisig.intents.deleted",
  "multisig.intents.feeUpdatedReady",
  "multisig.intents.readyToReview",
  "multisig.intents.invalidSignature",
  "multisig.intents.signatureImported",
  "multisig.intents.sharedOne",
  "multisig.intents.sharedMany",
] as const;

// `review.multisig.card.signersChanged` → `cardSignersChanged`; `multisig.intents.delete` →
// `intentsDelete`.
const camel = (key: string): string =>
  key
    .replace(/^(review\.)?multisig\./, "")
    .split(".")
    .map((part, index) => (index === 0 ? part : `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`))
    .join("");

/** The intent card's English strings, keyed by camelCase name. */
const multisigCopy = (): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries({ ...reviewStepsMultisigMessages.en, ...multisigMessages.en })
      .filter(
        ([key]) =>
          PREFIXES.some((prefix) => key.startsWith(prefix)) ||
          (SINGLES as readonly string[]).includes(key),
      )
      .map(([key, value]) => [camel(key), value]),
  );

const quoted = (value: string): string => JSON.stringify(value);

/** `MultisigCopy.generated.swift`. */
export const renderSwiftMultisigCopy = (): string =>
  [
    `// ${HEADER}`,
    "",
    "/// The extension's multisig intent-card copy (`review-steps-multisig.ts`, `multisig.ts`); placeholders are",
    "/// filled by the app.",
    "enum MultisigCopy {",
    ...sorted(multisigCopy()).map(([key, value]) => `    static let ${key} = ${quoted(value)}`),
    "}",
    "",
  ].join("\n");

/** `MultisigCopy.generated.kt`. */
export const renderKotlinMultisigCopy = (): string =>
  [
    `// ${HEADER}`,
    "package org.bramble.wallet.coordination",
    "",
    "/** The extension's multisig intent-card copy (`review-steps-multisig.ts`, `multisig.ts`); placeholders are filled by the app. */",
    "object MultisigCopy {",
    ...sorted(multisigCopy()).map(
      ([key, value]) => `    const val ${key} = ${quoted(value).replaceAll("$", "\\$")}`,
    ),
    "}",
    "",
  ].join("\n");

// --- Create flow (`multisig-deploy-view.ts`, `multisig-participant.ts`) ---------------------------
// Kept apart from the intent-card table above so the two grow without touching each other.

/** Repository-relative path of the iOS multisig create-flow copy table. */
export const MULTISIG_SETUP_COPY_SWIFT_PATH =
  "mobile/ios/Bramble/Screens/Multisig/MultisigSetupCopy.generated.swift";
/** Repository-relative path of the Android multisig create-flow copy table. */
export const MULTISIG_SETUP_COPY_KOTLIN_PATH =
  "mobile/android/app/src/main/java/org/bramble/wallet/coordination/MultisigSetupCopy.generated.kt";

const SETUP_PREFIXES = [
  "multisig.deploy.",
  "multisig.deployed.",
  "multisig.fund.",
  "multisig.participant.",
  "multisig.step.",
  // A shared account's private balances (`multisig-strk20-key-view.ts`, `-key-ui.ts`).
  "multisig.strk20.",
  "review.multisig.deploy.",
] as const;
const SETUP_SINGLES = [
  "multisig.add.subtitle",
  "multisig.list.create",
  // The private-balance form's amount and recipient, a CallSet card's Sign, and a proved relay's
  // Send (the panel's `multisig.home.send`; `review.multisig.strk20.send` would collide with the
  // generated `reviewStrk20Send` sentence).
  "multisig.home.send",
  "multisig.propose.amount",
  "multisig.propose.to",
  "review.multisig.strk20.sign",
  "multisig.signers.addParticipant",
  "multisig.signers.copyKey",
  "multisig.sync.keyConflict",
  "multisig.sync.none",
  "multisig.sync.updatedMany",
  "multisig.sync.updatedOne",
] as const;

// `multisig.participant.familyAccount` → `participantFamilyAccount`;
// `review.multisig.deploy.maxFee` → `reviewDeployMaxFee`.
const setupName = (key: string): string =>
  key
    .replace("multisig.", "")
    .split(".")
    .map((part, index) => (index === 0 ? part : `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`))
    .join("");

// A CallSet card's review (`call-review.ts`, `review-scope.ts`), rendered by the extension's own
// `reviewMultisigStrk20Calls` over sentinel values that become the apps' placeholders, so neither
// app restates a review sentence.
const SENTINEL = {
  account: "0xacc",
  other: "0xb0b",
  pool: "0x9001",
  scalar: "0x5ca1a7",
  token: "0x70c",
};
const callSetReviewCopy = (): Readonly<Record<string, string>> => {
  const { account, other, pool, scalar, token } = SENTINEL;
  const actions = [
    setViewingKey(),
    deposit(token, 7n),
    useNote(token),
    encNote(other, token, 7n),
    encNote(account, token, 7n),
    withdraw(other, token, 7n),
    withdraw(account, token, 7n),
  ];
  const calldata = redactStrk20Calldata(compileActionsCalldata(account, scalar, actions), scalar);
  const review = reviewMultisigStrk20Calls(
    [{ calldata: calldata ?? [], contractAddress: pool, entrypoint: "compile_actions" }],
    scalar,
    {
      accountAddress: account,
      chainId: "0x534e5f4d41494e",
      network: "{network}",
      poolAddress: pool,
      tokens: [{ address: token, decimals: 0, symbol: "SENTINEL" }],
    },
  );
  const lines = (review?.lines ?? []).map((line) =>
    line
      .replace("7 SENTINEL", "{value}")
      .replace(addressText(account), "{account}")
      .replace(addressText(other), "{recipient}"),
  );
  const names = [
    "Account",
    "Network",
    "Register",
    "Deposit",
    "Send",
    "Keep",
    "Withdraw",
    "WithdrawHere",
  ];
  if (!review || lines.length !== names.length)
    throw new Error("CallSet review copy did not render");
  // The proved relay before Send (`reviewMultisigStrk20Relay`): its title and fee line.
  const relay = reviewMultisigStrk20Relay(
    {
      call: { contractAddress: pool, entrypoint: "apply_actions" },
      feeAction: { amount: "7", token },
      request: { amount: "7", kind: "transfer", recipient: other, token },
    },
    {
      accountAddress: account,
      chainId: "0x534e5f4d41494e",
      network: "{network}",
      poolAddress: pool,
      tokens: [{ address: token, decimals: 0, symbol: "SENTINEL" }],
    },
  );
  const relayFee = relay?.lines.at(-1)?.replace("7 SENTINEL", "{value}");
  if (!relay || !relayFee?.includes("{value}")) throw new Error("relay review copy did not render");
  return Object.fromEntries([
    ["reviewStrk20Title", review.title],
    ...names.map((name, index) => [`reviewStrk20${name}`, lines[index] ?? ""]),
    ["reviewStrk20RelayTitle", relay.title],
    ["reviewStrk20RelayFee", relayFee],
  ]);
};

/**
 * A CallSet card's Discard (wallet-core's `discard_multisig_strk20_callset`): mobile-only, the
 * extension has no such action, so it is written once here.
 */
const MULTISIG_MOBILE_ONLY = {
  strk20Discard: "Discard",
  strk20Discarded: "Discarded.",
} as const;

/** The create flow's English strings (participants, approval, fund, deploy), a shared
 * account's sync result, and its private-balance section, keyed by name. */
const multisigSetupCopy = (): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries({
      ...multisigMessages.en,
      ...multisigProposeMessages.en,
      ...multisigSetupMessages.en,
      ...multisigSignerMessages.en,
      ...reviewStepsMultisigMessages.en,
    })
      .filter(
        ([key]) =>
          SETUP_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
          (SETUP_SINGLES as readonly string[]).includes(key),
      )
      .map(([key, value]) => [setupName(key), value])
      .concat(Object.entries(callSetReviewCopy()))
      .concat(Object.entries(MULTISIG_MOBILE_ONLY)),
  );

/** `MultisigSetupCopy.generated.swift`. */
export const renderSwiftMultisigSetupCopy = (): string =>
  [
    `// ${HEADER}`,
    "",
    "/// The extension's multisig create-flow copy (`multisig-setup.ts`, `multisig-signers.ts`,",
    "/// `review-steps-multisig.ts`); placeholders are filled by the app.",
    "enum MultisigSetupCopy {",
    ...sorted(multisigSetupCopy()).map(
      ([key, value]) => `    static let ${key} = ${quoted(value)}`,
    ),
    "}",
    "",
  ].join("\n");

/** `MultisigSetupCopy.generated.kt`. */
export const renderKotlinMultisigSetupCopy = (): string =>
  [
    `// ${HEADER}`,
    "package org.bramble.wallet.coordination",
    "",
    "/** The extension's multisig create-flow copy; placeholders are filled by the app. */",
    "object MultisigSetupCopy {",
    ...sorted(multisigSetupCopy()).map(
      ([key, value]) => `    const val ${key} = ${quoted(value).replaceAll("$", "\\$")}`,
    ),
    "}",
    "",
  ].join("\n");
