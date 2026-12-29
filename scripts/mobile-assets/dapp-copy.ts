/**
 * The in-app browser's copy (P16), rendered for both apps so neither restates a string. The
 * connection and sign cards and the site warnings are the extension's own signing text (the side
 * panel's `approval-connect-card.ts`, `approval-cards.ts`'s sign card, `sign-request.ts` and
 * `@bramble/permissions` insight messages), imported verbatim:
 * approval and warning sentences are edited as a reviewed group, never here. `{target}` and
 * `{tld}` are filled in by the apps from the core's `SiteWarning`. The connected-sites screen
 * (Settings, wallet-core A9) reads the extension's `shell.sites.*` and `settings.origins.*` strings;
 * the apps fill `{count}`, `{name}` and `{origin}`. The STRK20 site cards (wallet-core v0.19.0) take
 * `approval-cards.ts`'s private-request copy, the background's `strk20Review.*` summary lines and
 * the notice lines of `privacy-blocker.ts`; the apps fill `{count}`, `{token}`, `{origin}`,
 * `{label}`, `{nonce}` and `{address}`. Settings › Shadow accounts reads `shadow-accounts-copy.ts`'s
 * `privacy.shadow.*` strings and its sweep review the background's `strk20Review.*` lines; the apps
 * fill `{address}`, `{nonces}`, `{nonce}`, `{origin}`, `{tokens}`, `{fee}`, `{amount}` and `{token}`.
 * A presented multisig's invoke card (wallet-core v0.20.0) takes `approval.invoke.proposal` and
 * `approval.invoke.saveForSigners`, and the presented-account choice `shell.header.multisigAccount`.
 */
import { insightMessages } from "@bramble/permissions/insight-messages";
import { strk20ReviewMessages } from "@bramble/privacy/review-messages";
import {
  PRIVATE_REQUEST_FAILED_NOTICE,
  PRIVATE_SERVICES_UNAVAILABLE_NOTICE,
  SHADOW_ACCOUNT_RECORD_LIMIT_NOTICE,
} from "@bramble/wallet-protocol/privacy-blocker";
// Not package exports: the English catalogs, read here only to pin the mobile copy to them.
import { privacyMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/privacy";
import { reviewApprovalMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/review-approvals";
import { reviewDetailMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/review-details";
import { reviewSignMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/review-sign";
import { reviewStepsAccountMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/review-steps-account";
import { settingsMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/settings";
import { shellMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/shell";
import { shellScreenMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/shell-screens";
import { HEADER, sorted } from "./shared";

/** Repository-relative path of the iOS browser copy table. */
export const DAPP_COPY_SWIFT_PATH = "mobile/ios/Bramble/Browser/DappCopy.generated.swift";
/** Repository-relative path of the Android browser copy table. */
export const DAPP_COPY_KOTLIN_PATH =
  "mobile/android/app/src/main/java/org/bramble/wallet/browser/DappCopy.generated.kt";

/** The browser screen's own strings; the extension has no browser, so they are written once here. */
const DAPP_MOBILE_ONLY = {
  addressInvalid: "Enter an https address",
  addressPlaceholder: "Site address",
  browserTitle: "Browser",
  browserUnavailable: "Browser unavailable",
  leaveSite: "Leave site",
  reviewFee: "Review fee",
  checkingFee: "Checking network fee…",
  closeRequest: "Close",
  watchNftClaim721: "Site reports ERC-721",
  watchNftClaim1155: "Site reports ERC-1155",
  // The extension keeps its multisig choice in preferences, so it has no unreadable state.
  presentedUnreadable: "Couldn't open your multisig choice. Choose an account for sites.",
} as const;

const camel = (key: string): string =>
  key.replace(/\.([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** The connected-sites screen: `shell.sites.*` as `sites*`, its title, toasts and retry. */
const sitesCopy = (): Readonly<Record<string, string>> => {
  const settings = settingsMessages.en;
  return {
    ...Object.fromEntries(
      Object.entries(shellScreenMessages.en)
        .filter(([key]) => key.startsWith("shell.sites."))
        .map(([key, value]) => [camel(key.replace("shell.", "")), value]),
    ),
    sitesAccountDisconnected: settings["settings.origins.accountDisconnected"],
    sitesRevokeFailed: settings["settings.origins.revokeFailed"],
    sitesSiteDisconnected: settings["settings.origins.siteDisconnected"],
    sitesTitle: settings["settings.dock.connectedSites"],
    sitesTryAgain: shellMessages.en["shell.tryAgain"],
  };
};

/** The STRK20 site cards (`approval-cards.ts`): card copy, summary lines and notices. */
const strk20Copy = (): Readonly<Record<string, string>> => {
  const approvals = reviewApprovalMessages.en;
  const details = reviewDetailMessages.en;
  const review = strk20ReviewMessages.en;
  return {
    strk20Approve: approvals["approval.approve"],
    strk20BalancesAction: approvals["approval.balances.action"],
    strk20BalancesAll: review["strk20Review.balances.all"],
    strk20BalancesHintAll: approvals["approval.balances.hintAll"],
    strk20BalancesHintListed: approvals["approval.balances.hintListed"],
    strk20BalancesMany: review["strk20Review.balances.many"],
    strk20BalancesOne: review["strk20Review.balances.one"],
    strk20BalancesTitle: approvals["approval.balances.title"],
    strk20BalancesToken: review["strk20Review.balances.token"],
    strk20Constraints: approvals["approval.strk20.constraints"],
    strk20DisclosureConstraints: approvals["approval.disclosure.constraints"],
    strk20InvokeTitle: approvals["approval.strk20.title"],
    strk20Outcome: approvals["approval.strk20.outcome"],
    strk20RecordLimitNotice: SHADOW_ACCOUNT_RECORD_LIMIT_NOTICE,
    strk20RegisterAction: approvals["approval.register.action"],
    strk20RegisterHint: approvals["approval.register.hint"],
    strk20RegisterTitle: approvals["approval.register.title"],
    strk20RelayAmount: details["detail.params.amount"],
    strk20RelayRecipient: details["detail.params.recipient"],
    strk20RelayTitle: details["detail.params.relayTitle"],
    strk20RelayToken: details["detail.params.token"],
    strk20RequestFailedNotice: PRIVATE_REQUEST_FAILED_NOTICE,
    strk20ServicesUnavailableNotice: PRIVATE_SERVICES_UNAVAILABLE_NOTICE,
    strk20ShadowAction: approvals["approval.shadow.action"],
    strk20FeeRaw: review["strk20Review.fee.raw"],
    strk20PlanRelay: review["strk20Review.plan.relay"],
    strk20ShadowAnonymizer: review["strk20Review.shadow.anonymizer"],
    strk20ShadowCommitment: review["strk20Review.shadowShare.commitment"],
    strk20ShadowControl: review["strk20Review.shadow.control"],
    strk20ShadowCollectsAllTo: review["strk20Review.shadow.collectsAllTo"],
    strk20ShadowRunsMany: review["strk20Review.shadow.runsMany"],
    strk20ShadowRunsOne: review["strk20Review.shadow.runsOne"],
    strk20ShadowSettles: review["strk20Review.shadow.settles"],
    strk20ShadowSettlesNothing: review["strk20Review.shadow.settlesNothing"],
    strk20ShadowSettlesTo: review["strk20Review.shadow.settlesTo"],
    strk20ShadowSweep: review["strk20Review.shadow.sweep"],
    strk20ShadowHint: approvals["approval.shadow.hint"],
    strk20ShadowLabel: review["strk20Review.shadowShare.label"],
    strk20ShadowNonce: review["strk20Review.shadowShare.nonce"],
    strk20ShadowTitle: approvals["approval.shadow.title"],
    strk20Working: approvals["approval.decision.approvedTitle"],
    strk20WorkingHint: approvals["approval.screen.liveCopy"],
  };
};

/** Settings › Shadow accounts (`shadow-accounts-copy.ts`): the list, Check balances and Sweep. */
const shadowAccountsCopy = (): Readonly<Record<string, string>> => {
  const privacy = privacyMessages.en;
  return {
    shadowAccountsCheck: privacy["privacy.shadow.check"],
    shadowAccountsConfirmSweep: reviewStepsAccountMessages.en["review.privacy.confirmSweep"],
    shadowAccountsEmpty: privacy["privacy.shadow.empty"],
    shadowAccountsNothingHeld: privacy["privacy.shadow.nothingHeld"],
    shadowAccountsOtherAnonymizer: privacy["privacy.shadow.otherAnonymizer"],
    shadowAccountsReadReason: privacy["privacy.shadow.readReason"],
    shadowAccountsSweep: privacy["privacy.shadow.sweep"],
    shadowAccountsSweepSent: privacy["privacy.shadow.sweepSent"],
    shadowAccountsTitle: privacy["privacy.shadow.title"],
    shadowAccountsUndeployed: privacy["privacy.shadow.undeployed"],
    shadowAccountsUnlisted: privacy["privacy.shadow.unlisted"],
  };
};

/** Every string the browser and its connection card show, keyed by camelCase name. */
const dappCopy = (): Readonly<Record<string, string>> => {
  const details = reviewDetailMessages.en;
  const approvals = reviewApprovalMessages.en;
  const signing = reviewSignMessages.en;
  return {
    ...DAPP_MOBILE_ONLY,
    ...sitesCopy(),
    ...strk20Copy(),
    ...shadowAccountsCopy(),
    ...Object.fromEntries(
      Object.entries(insightMessages.en).map(([key, value]) => [camel(key), value]),
    ),
    connectAccount: approvals["approval.context.account"],
    connectAction: details["detail.connect.action"],
    connectCancel: details["detail.connect.cancel"],
    connectNoFee: approvals["approval.noFee"],
    connectSelectAccount: details["detail.connect.selectAccount"],
    connectShares: details["detail.connect.shares"],
    connectTitle: details["detail.connect.title"],
    signAction: approvals["approval.sign.action"],
    signConstraints: approvals["approval.sign.constraints"],
    signDeny: approvals["approval.card.deny"],
    signHint: approvals["approval.sign.hint"],
    signOutcome: approvals["approval.sign.outcome"],
    signOutsideExecution: signing["signing.outsideExecution"],
    signRaw: signing["signing.raw"],
    signTitle: approvals["approval.sign.title"],
    signWontSend: approvals["approval.payment.wontSend"],
    invokeTitle: approvals["approval.invoke.title"],
    invokeProposal: approvals["approval.invoke.proposal"],
    invokeSaveForSigners: approvals["approval.invoke.saveForSigners"],
    multisigAccount: shellMessages.en["shell.header.multisigAccount"],
    switchAction: approvals["approval.switch.action"],
    switchTitle: approvals["approval.switch.title"],
    watchAction: details["detail.watch.action"],
    watchAlreadyTracked: details["detail.watch.alreadyTracked"],
    watchTitle: details["detail.watch.title"],
    watchNftAction: details["detail.watch.nftAction"],
    watchNftTitle: details["detail.watch.nftTitle"],
    watchNftTokenId: details["detail.watch.tokenId"],
  };
};

const quoted = (value: string): string => JSON.stringify(value);

/** `DappCopy.generated.swift`. */
export const renderSwiftDappCopy = (): string =>
  [
    `// ${HEADER}`,
    "",
    "/// The in-app browser's copy: the extension's connection and sign cards, site warnings and connected sites, verbatim.",
    "enum DappCopy {",
    ...sorted(dappCopy()).map(([key, value]) => `    static let ${key} = ${quoted(value)}`),
    "}",
    "",
  ].join("\n");

/** `DappCopy.generated.kt`. */
export const renderKotlinDappCopy = (): string =>
  [
    `// ${HEADER}`,
    "package org.bramble.wallet.browser",
    "",
    "/** The in-app browser's copy: the extension's connection and sign cards, site warnings and connected sites, verbatim. */",
    "object DappCopy {",
    ...sorted(dappCopy()).map(
      ([key, value]) => `    const val ${key} = ${quoted(value).replaceAll("$", "\\$")}`,
    ),
    "}",
    "",
  ].join("\n");
