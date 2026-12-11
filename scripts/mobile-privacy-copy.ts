/**
 * The privacy surfaces' copy for the mobile apps (docs/privacy.md §2, fixture 6), read from the
 * extension's rendered templates, and the Swift/Kotlin tables rendered from it. Only the two
 * `mobileOnly` strings are not the extension's: the "Unsupported" blocker (§2.7), listed apart so
 * the drift test and product sign-off can enumerate them.
 */

import { defaultWalletPreferences } from "@bramble/settings/preferences";
import { account } from "@bramble/testkit/sidepanel";
import { routeFor, type ValueBucket } from "@bramble/transactions/send-routes";
import {
  PRIVACY_DEPLOY_REQUIRED,
  PRIVACY_FUNDS_REQUIRED,
  PRIVACY_OTHER_WALLET,
  PRIVACY_OTHER_WALLET_ACTION,
  PRIVACY_OTHER_WALLET_NEXT,
  PRIVACY_REGISTRATION_UNCHECKED,
} from "@bramble/wallet-protocol/privacy-blocker";
import { t, type UiMessageKey } from "../packages/presentation/wallet-ui/src/i18n/messages";
import type { WalletStatus } from "../packages/presentation/wallet-ui/src/popup/responses/responses";
import { homeTabs } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/portfolio/home-tabs";
import { homeScreen } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/portfolio/home-view";
import type { PrivacyBlockerKind } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/privacy/privacy-model";
import { privacyFlow } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/privacy/privacy-views";
import { privacyPoolNotice } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/send/receive-view";
import { routeDisclosureHtml } from "../packages/presentation/wallet-ui/src/sidepanel/journeys/send/transfer-review-routes";
import { privacyDataIssue } from "../packages/presentation/wallet-ui/src/sidepanel/shared/network-status";
import { shieldTile } from "../packages/presentation/wallet-ui/src/sidepanel/shell/wallet-shell";
import { disclosureFor } from "./mobile-privacy-gates";

/** Repository-relative paths of the generated copy tables. */
export const PRIVACY_COPY_SWIFT_PATH = "mobile/ios/Bramble/Privacy/PrivacyCopy.generated.swift";
export const PRIVACY_COPY_KOTLIN_PATH =
  "mobile/android/app/src/main/java/org/bramble/wallet/privacy/PrivacyCopy.generated.kt";

/** The two strings mobile adds (docs/privacy.md §2.7), pending product sign-off. */
export const PRIVACY_MOBILE_ONLY = {
  unsupportedBody:
    "Activating, shielding and private sends need the Bramble extension for now. Your private balance is safe and visible here.",
  unsupportedTitle: "Not available in the mobile app yet",
} as const;

const preferences = defaultWalletPreferences();
const eth = preferences.tokens.find((t) => t.networkId === "SN_MAIN" && t.symbol === "ETH");
const strk = preferences.tokens.find((t) => t.networkId === "SN_MAIN" && t.symbol === "STRK");
const status: WalletStatus = {
  accountCount: 1,
  accounts: [account],
  activeAccountId: account.id,
  hasVault: true,
  locked: false,
  network: "Starknet Mainnet",
  networkId: "SN_MAIN",
  networks: [{ id: "SN_MAIN", name: "Starknet Mainnet" }],
  ready: true,
};

const ENTITIES: Readonly<Record<string, string>> = {
  "&#39;": "'",
  "&amp;": "&",
  "&gt;": ">",
  "&lt;": "<",
  "&quot;": '"',
};
const decode = (text: string): string =>
  text.replace(/&#39;|&amp;|&gt;|&lt;|&quot;/g, (entity) => ENTITIES[entity] ?? entity);
const texts = (html: string): string[] =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .split(/<[^>]+>/)
    .map((part) => decode(part.replace(/\s+/g, " ").trim()))
    .filter((part) => part.length > 0);
const pick = (html: string, pattern: RegExp): string => {
  const found = pattern.exec(html)?.[1];
  if (found === undefined) throw new Error(`copy not found: ${pattern}`);
  return decode(found.replace(/\s+/g, " ").trim());
};
const tokenId = eth?.id ?? "";

const flow = (journey: Parameters<typeof privacyFlow>[2]): string =>
  privacyFlow(status, preferences, journey);
const blocked = (kind: PrivacyBlockerKind) => {
  const html = flow({ blocker: { kind, message: "HINT" }, stage: "blocked", tokenId });
  const buttons = [...html.matchAll(/<button[\s\S]*?<\/button>/g)].map((m) =>
    texts(m[0]).join(" "),
  );
  return {
    action: buttons.find((label) => label !== "" && label !== "Back to wallet") ?? "",
    body: pick(html, /<h2>[^<]*<\/h2>\s*<p>([^<]*)<\/p>/),
    title: pick(html, /<h2>([^<]*)<\/h2>/),
  };
};

const rowHtml = (reading: Parameters<typeof disclosureFor>[0]): string =>
  homeTabs(
    { balances: eth ? [{ ...eth, balance: "1", formatted: "1" }] : [] },
    preferences,
    {},
    {},
    "usd",
    disclosureFor(reading),
    true,
  );
// The private line of a row: the second breakdown value (the first is the public balance).
const rowLine = (reading: Parameters<typeof disclosureFor>[0]): string =>
  decode(
    [
      ...rowHtml(reading).matchAll(/<span class="token-breakdown-value">([^<]*)<\/span>/g),
    ][1]?.[1] ?? "",
  );

/** Every privacy string the mobile screens show, keyed as the generated tables name it. */
export const computePrivacyCopy = (gates: {
  readonly journeys: readonly { readonly deploymentRead: string; readonly detail: string | null }[];
  readonly static: readonly {
    readonly deployment: string;
    readonly detail: { readonly actions: readonly string[] };
    readonly reading: string;
  }[];
}) => {
  const actions = (reading: string, deployment = "deployed") =>
    gates.static.find((row) => row.reading === reading && row.deployment === deployment)?.detail
      .actions ?? [];
  const [detailShield = "", detailUnshield = ""] = actions("registered");
  // A deployed, unregistered account's first shield is offered directly (789); with the
  // deployment unknown the control still opens the journey.
  const [detailShieldFirst = ""] = actions("unregistered");
  const [detailGoPrivate = ""] = actions("unregistered", "unknown");
  const preparing = flow({ progress: null, stage: "preparing", step: "discovering", tokenId });
  const failedHome = homeTabs(
    { balances: [] },
    preferences,
    {},
    {},
    "usd",
    disclosureFor("failed"),
  );
  const registeredHome = homeTabs(
    { balances: eth ? [{ ...eth, balance: "1", formatted: "1" }] : [] },
    preferences,
    {},
    {},
    "usd",
    disclosureFor("registered"),
    true,
  );
  const hero = homeScreen(
    status,
    account,
    { balances: [] },
    0,
    true,
    preferences,
    {},
    {},
    "usd",
    disclosureFor("registered"),
  );
  const notice = (action: "deploy-first" | "fund-first" | "register") =>
    texts(privacyPoolNotice(disclosureFor("unregistered"), action));
  const tile = (...args: Parameters<typeof shieldTile>) => shieldTile(...args);
  const aria = (html: string) => pick(html, /aria-label="([^"]*)"/);
  const label = (html: string) => pick(html, /<span class="tile-label">([^<]*)<\/span>/);
  const kinds: PrivacyBlockerKind[] = ["deploy", "fund", "ledger", "network", "pending", "service"];
  const blockers = Object.fromEntries(kinds.map((kind) => [kind, blocked(kind)]));
  const [registerTitle, registerBody, registerAction] = notice("register");
  const [, fundBody] = notice("fund-first");
  const [, deployBody] = notice("deploy-first");
  const copy: Record<string, string> = {
    backToWallet: pick(preparing, /id="privacy-cancel"[^>]*>([^<]*)</),
    deployRequired: PRIVACY_DEPLOY_REQUIRED,
    deploymentUnchecked:
      gates.journeys.find((row) => row.deploymentRead === "throws")?.detail ?? "",
    detailGoPrivate,
    detailShield,
    detailShieldFirst,
    detailUnshield,
    fundsRequired: PRIVACY_FUNDS_REQUIRED,
    headerJourney: pick(
      flow({ blocker: { kind: "service", message: "" }, stage: "blocked", tokenId }),
      /<h1[^>]*>([^<]*)<\/h1>/,
    ),
    heroShielded: pick(hero, /<p class="hero-stale">[\s\S]*?<span>([^<]*)<\/span>/),
    lineDiscovering: rowLine("loading"),
    lineUnavailable: rowLine("failed"),
    otherWallet: PRIVACY_OTHER_WALLET,
    otherWalletAction: PRIVACY_OTHER_WALLET_ACTION,
    otherWalletNext: PRIVACY_OTHER_WALLET_NEXT,
    noticeDeployFirstBody: deployBody ?? "",
    noticeFundFirstBody: fundBody ?? "",
    noticeRegisterAction: registerAction ?? "",
    noticeRegisterBody: registerBody ?? "",
    noticeTitle: registerTitle ?? "",
    preparingHint: pick(preparing, /id="privacy-liveness">([^<]*)</),
    preparingTitle: pick(preparing, /<h2>([^<]*)<\/h2>/),
    privateBalance: pick(
      registeredHome,
      /token-breakdown-label">[^<]*<svg[\s\S]*?<\/svg>([^<]*)<\/span>/,
    ),
    privateBalances: pick(failedHome, /private-balance-label">[\s\S]*?<span>([^<]*)<\/span>/),
    publicBalance: pick(
      registeredHome,
      /<span class="token-breakdown-label">(Public balance)<\/span>/,
    ),
    registrationUnchecked: PRIVACY_REGISTRATION_UNCHECKED,
    registerToStart: pick(
      rowHtml("unregistered"),
      /token-breakdown-register[\s\S]*?<\/span>\s*<span>([^<]*)<\/span>/,
    ),
    retry: pick(failedHome, /data-privacy-retry[\s\S]*?<span class="token-fiat">([^<]*)<\/span>/),
    statusRefreshing:
      privacyDataIssue("home", account, status, disclosureFor("loading"), false) ?? "",
    statusUnavailable:
      privacyDataIssue("home", account, status, disclosureFor("failed"), false) ?? "",
    tileActivateAria: aria(tile(strk?.id ?? "", false, true, true)),
    tileDeployAria: aria(tile(strk?.id ?? "", false, false, true)),
    tileDeployLabel: label(tile(strk?.id ?? "", false, false, true)),
    tileFundAria: aria(tile(strk?.id ?? "", false, false, false)),
    tileFundLabel: label(tile(strk?.id ?? "", false, false, false)),
    tileNoTokenAria: aria(tile(null, false)),
    tileReadyAria: aria(tile(strk?.id ?? "", true, true, true)),
    tileShieldLabel: label(tile(strk?.id ?? "", true, true, true)),
    ...Object.fromEntries(
      kinds.flatMap((kind) => {
        const entry = blockers[kind] ?? { action: "", body: "", title: "" };
        const key = kind.charAt(0).toUpperCase() + kind.slice(1);
        return [
          [`blocked${key}Title`, entry.title],
          [`blocked${key}Body`, entry.body],
          [`blocked${key}Action`, entry.action],
        ];
      }),
    ),
    ...Object.fromEntries(
      texts(preparing.split('<ol class="privacy-task-list">')[1]?.split("</ol>")[0] ?? "").map(
        (task, index) => [`preparingTask${index + 1}`, task],
      ),
    ),
  };
  const later = {
    failure: texts(
      flow({
        error: "ERROR",
        errorDetails: "ERROR",
        severity: "danger",
        stage: "failure",
        tokenId,
      }),
    ),
    proving: texts(flow({ progress: null, stage: "preparing", step: "proving", tokenId })),
    success: texts(
      flow({ hash: "0x1", kind: "register", stage: "success", symbol: "ETH", tokenId }),
    ),
  };
  return {
    later,
    mobileOnly: PRIVACY_MOBILE_ONLY,
    strings: { ...copy, ...computePrivacyWriteCopy() },
  };
};

/**
 * The STRK20 write journeys' strings (docs/privacy.md §11), straight from the extension's catalog:
 * the proving wait and its progress line, the activation review (signing text, so never reworded
 * here), the working, success and failure screens. `{…}` placeholders are filled by the apps.
 */
const WRITE_KEYS: Readonly<Record<string, UiMessageKey>> = {
  actionViewActivity: "privacy.action.viewActivity",
  failureCopyDetails: "privacy.failure.copyDetails",
  failureNoRetry: "privacy.failure.noRetry",
  failureNotCompleted: "privacy.failure.notCompleted",
  failureStatusUnknown: "privacy.failure.statusUnknown",
  liveness: "privacy.liveness",
  phaseBuildingProofRequest: "privacy.phase.buildingProofRequest",
  phaseProving: "privacy.phase.proving",
  phaseRelayingPrivately: "privacy.phase.relayingPrivately",
  phaseStarting: "privacy.phase.starting",
  phaseWaitingPoolMaturity: "privacy.phase.waitingPoolMaturity",
  progressLine: "privacy.progress.line",
  progressLineAttempt: "privacy.progress.lineAttempt",
  progressMinutes: "privacy.progress.minutes",
  progressSeconds: "privacy.progress.seconds",
  provingBody: "privacy.preparing.proving.body",
  provingHint: "privacy.provingHint",
  provingTitle: "privacy.preparing.proving.title",
  reviewActivate: "review.privacy.activate",
  reviewCost: "review.privacy.cost",
  reviewMaxFee: "review.privacy.maxFee",
  reviewNetwork: "review.privacy.network",
  reviewOutcome: "review.privacy.outcome",
  reviewOutcomeWithPoolFee: "review.privacy.outcomeWithPoolFee",
  reviewPoolFee: "review.privacy.poolFee",
  reviewPoolFeeValue: "review.privacy.poolFeeValue",
  reviewPool: "review.privacy.pool",
  reviewPublicAccountTransaction: "review.privacy.publicAccountTransaction",
  reviewRegistrationPublic: "review.privacy.registrationPublic",
  reviewReviewedIntent: "review.privacy.reviewedIntent",
  reviewSubmission: "review.privacy.submission",
  reviewTechnical: "review.privacy.technical",
  reviewUnavailable: "review.privacy.unavailable",
  reviewWhatWillHappen: "review.privacy.whatWillHappen",
  successBody: "privacy.success.body",
  successTitle: "privacy.success.title",
  taskDiscoverBalance: "privacy.task.discoverBalance",
  taskGenerateAndAuthorize: "privacy.task.generateAndAuthorize",
  taskReviewComplete: "privacy.task.reviewComplete",
  workingBody: "privacy.working.body",
  workingTitle: "privacy.working.title",
  reviewAmount: "review.send.amount",
  shieldAmount: "send.mode.shield.amount",
  shieldConfirm: "review.send.confirm.shield",
  shieldFailed: "send.mode.shield.failed",
  shieldNote: "review.send.note.shield",
  shieldPreparing: "send.mode.shield.preparing",
  shieldReceipt: "send.receipt.shielded",
  shieldReview: "send.mode.shield.review",
  shieldReviewTitle: "review.send.title.shield",
  shieldSuccess: "send.mode.shield.success",
  shieldWorking: "send.mode.shield.working",
  bucketPrivate: "review.send.bucket.private",
  bucketPublic: "review.send.bucket.public",
  bucketToPrivate: "send.bucket.toPrivate",
  bucketToPublic: "send.bucket.toPublic",
  feeFromPrivate: "review.send.fee.fromPrivate",
  feeAmountPaidBy: "review.send.fee.amountPaidBy",
  unlockBody: "settings.privacyUnlock.body",
  unlockConfirm: "settings.privacyUnlock.confirm",
  unlockDone: "settings.privacyUnlock.done",
  unlockFailed: "settings.privacyUnlock.failed",
  unlockNone: "settings.privacyUnlock.none",
  unlockRisk: "settings.privacyUnlock.risk",
  unlockRiskTitle: "settings.privacyUnlock.riskTitle",
  unlockTitle: "settings.privacyUnlock.title",
  feeEstimated: "review.send.fee.estimated",
  feeFee: "review.send.fee.fee",
  feePaidBy: "review.send.fee.paidBy",
  feePool: "review.send.fee.pool",
  reviewAccount: "review.send.account",
  reviewMovement: "review.send.movement",
  reviewVisibility: "review.send.visibility",
  sendFailed: "send.mode.send.failed",
  sendNote: "review.send.note.send",
  sendReceipt: "send.receipt.sentTo",
  unshieldAmount: "send.mode.unshield.amount",
  unshieldConfirm: "review.send.confirm.unshield",
  unshieldFailed: "send.mode.unshield.failed",
  unshieldNote: "review.send.note.unshield",
  unshieldPreparing: "send.mode.unshield.preparing",
  unshieldReceipt: "send.receipt.unshielded",
  unshieldReview: "send.mode.unshield.review",
  unshieldReviewTitle: "review.send.title.unshield",
  unshieldSuccess: "send.mode.unshield.success",
  unshieldWorking: "send.mode.unshield.working",
};

/** The text of the Visibility line `routeDisclosureHtml` renders for a private-balance route. */
const visibility = (destination: ValueBucket): string => {
  const html = routeDisclosureHtml(routeFor("private", destination));
  const text = html.split('<p class="review-fee">')[1]?.split("</p>")[0] ?? "";
  if (text === "")
    throw new Error(`the ${destination} route disclosure has no review-fee paragraph`);
  // `&amp;` last, so an escaped entity is not decoded twice.
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
};

/** Fills every `{name}` placeholder with itself, so `t` returns the catalog's template. */
const PLACEHOLDERS: Readonly<Record<string, string>> = new Proxy(
  {},
  { get: (_target, name) => `{${String(name)}}` },
);

/** The catalog's template for `key`, placeholders kept for the apps to fill. */
const template = (key: UiMessageKey): string =>
  (t as (key: UiMessageKey, params: Readonly<Record<string, string>>) => string)(key, PLACEHOLDERS);

/** The write journeys' strings, keyed as the generated tables name them. */
export const computePrivacyWriteCopy = (): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(WRITE_KEYS).map(([name, key]) => [name, template(key)])),
  // The review's Visibility line for a private send and an unshield (private → public).
  visibilityPrivateSend: visibility("private"),
  visibilityUnshield: visibility("public"),
});

const swiftString = (value: string): string => JSON.stringify(value);

/** The Swift and Kotlin copy tables for a copy section (from the committed fixture). */
export const renderPrivacyCopy = (copy: {
  readonly mobileOnly: Record<string, string>;
  readonly strings: Record<string, string>;
}): { readonly kotlin: string; readonly swift: string } => {
  const entries = [...Object.entries(copy.strings), ...Object.entries(copy.mobileOnly)].sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  const header =
    "Generated by scripts/generate-mobile-privacy-vectors.ts from the extension's privacy surfaces. Do not edit.";
  const swift = [
    `// ${header}`,
    "",
    "/// The extension's privacy strings (`extension-privacy-copy.json`). `unsupported*` are the two",
    "/// mobile-only strings (docs/privacy.md §2.7).",
    "enum PrivacyCopy {",
    ...entries.map(([key, value]) => `    static let ${key} = ${swiftString(value)}`),
    "}",
    "",
  ].join("\n");
  const kotlin = [
    `// ${header}`,
    "package org.bramble.wallet.privacy",
    "",
    "/** The extension's privacy strings; `unsupported*` are the two mobile-only strings. */",
    "object PrivacyCopy {",
    ...entries.map(
      ([key, value]) => `    const val ${key} = ${JSON.stringify(value).replaceAll("$", "\\$")}`,
    ),
    "}",
    "",
  ].join("\n");
  return { kotlin, swift };
};
