/**
 * The extension's read-only Home flag and second-factor recovery copy (`review.recovery.*` in
 * `review-steps-account.ts`, the undeployed-Braavos line, the two fallback toasts in
 * `recovery-ui.ts`, and the read-only Shield tile's label), rendered for the mobile Home notice so neither app restates a consent
 * sentence. These are approval/review text pinned by `tests/i18n/review-pins-steps.ts`;
 * `{at}`, `{from}`, `{until}`, `{change}`, `{fee}`, `{date}` and `{time}` are filled in by the apps
 * exactly as the side panel's `t()` fills them.
 */
import { UNDEPLOYED_BRAAVOS_REFUSAL } from "@bramble/wallet-model/account-families";
// Not a package export: the English catalog, read here only to pin the mobile copy to it.
import { reviewStepsAccountMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/review-steps-account";
import { shellMessages } from "../../packages/presentation/wallet-ui/src/i18n/messages/shell";
import {
  RECOVERY_REVIEW_FAILED,
  RECOVERY_SUBMIT_FAILED,
} from "../../packages/presentation/wallet-ui/src/sidepanel/journeys/portfolio/recovery-ui";
import { HEADER, sorted } from "./shared";

/** Repository-relative path of the iOS recovery copy table. */
export const RECOVERY_COPY_SWIFT_PATH =
  "mobile/ios/Bramble/Screens/Wallet/RecoveryCopy.generated.swift";
/** Repository-relative path of the Android recovery copy table. */
export const RECOVERY_COPY_KOTLIN_PATH =
  "mobile/android/app/src/main/java/org/bramble/wallet/ui/wallet/RecoveryCopy.generated.kt";

const PREFIX = "review.recovery.";

// `review.recovery.braavos.started` → `braavosStarted`.
const camel = (key: string): string =>
  key
    .slice(PREFIX.length)
    .split(".")
    .map((part, index) => (index === 0 ? part : `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`))
    .join("");

/** The recovery strings, keyed by camelCase name. */
const recoveryCopy = (): Readonly<Record<string, string>> => ({
  ...Object.fromEntries(
    Object.entries(reviewStepsAccountMessages.en)
      .filter(([key]) => key.startsWith(PREFIX))
      .map(([key, value]) => [camel(key), value]),
  ),
  undeployedBraavos: UNDEPLOYED_BRAAVOS_REFUSAL,
  reviewFailed: RECOVERY_REVIEW_FAILED,
  submitFailed: RECOVERY_SUBMIT_FAILED,
  // The greyed Shield tile's accessible label (`wallet-shell.ts`).
  shieldReadOnly: shellMessages.en["shell.tile.shieldReadOnly"],
});

const quoted = (value: string): string => JSON.stringify(value);

/** `RecoveryCopy.generated.swift`. */
export const renderSwiftRecoveryCopy = (): string =>
  [
    `// ${HEADER}`,
    "",
    "/// The extension's read-only flag and recovery copy (`review-steps-account.ts`, `recovery-ui.ts`);",
    "/// placeholders are filled by the app.",
    "enum RecoveryCopy {",
    ...sorted(recoveryCopy()).map(([key, value]) => `    static let ${key} = ${quoted(value)}`),
    "}",
    "",
  ].join("\n");

/** `RecoveryCopy.generated.kt`. */
export const renderKotlinRecoveryCopy = (): string =>
  [
    `// ${HEADER}`,
    "package org.bramble.wallet.ui.wallet",
    "",
    "/** The extension's read-only flag and recovery copy (`review-steps-account.ts`, `recovery-ui.ts`); placeholders are filled by the app. */",
    "object RecoveryCopy {",
    ...sorted(recoveryCopy()).map(
      ([key, value]) => `    const val ${key} = ${quoted(value).replaceAll("$", "\\$")}`,
    ),
    "}",
    "",
  ].join("\n");
