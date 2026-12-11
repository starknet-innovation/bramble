/**
 * Toast behaviour the iOS toast reproduces, read from the side panel's toast implementation
 * (`shared/dom.ts`): how long each tone stays, the swipe-dismiss thresholds, and the copy-control
 * wording. The tone lifetimes and the copy confirmation are exported constants there (also read
 * by `accounts.ts` for the core's `copy_feedback()`), so they are imported; the swipe thresholds
 * and labels are literals, so this module reads that exact source text, as `colors.ts` reads the
 * stylesheet source, and a change in shape throws rather than falling back to a remembered number.
 */
import { uiCatalogs } from "../../packages/presentation/wallet-ui/src/i18n/messages";
import {
  COPY_CONFIRM_MS,
  ERROR_TOAST_MS,
  SUCCESS_TOAST_MS,
} from "../../packages/presentation/wallet-ui/src/sidepanel/shared/dom";

/** Source file the toast behaviour is declared in, read from disk by the caller. */
export const TOAST_SOURCE = "packages/presentation/wallet-ui/src/sidepanel/shared/dom.ts";

const one = (source: string, pattern: RegExp, what: string): string => {
  const matches = [...source.matchAll(new RegExp(pattern.source, "g"))];
  const value = matches[0]?.[1];
  if (matches.length !== 1 || value === undefined) {
    throw new Error(`Expected exactly one ${what} in ${TOAST_SOURCE}, found ${matches.length}`);
  }
  return value;
};

/** The tone lifetimes (ms) and swipe-dismiss thresholds (px/ms, px, px), read from `source`. */
const toastTimings = (source: string) => ({
  successMs: String(SUCCESS_TOAST_MS),
  errorMs: String(ERROR_TOAST_MS),
  swipeVelocity: one(source, /if \(velocity > (\d*\.?\d+) \|\|/, "swipe velocity"),
  swipeDistance: one(source, /Math\.abs\(dx\) > (\d+)\)/, "swipe distance"),
  swipeFade: one(source, /1 - Math\.abs\(dx\) \/ (\d+)/, "swipe fade"),
});

/** The toast timings, thresholds and copy labels, in Swift. */
export const renderSwiftToast = (source: string): string[] => {
  const timing = toastTimings(source);
  // The labels are UI messages: the source names their keys, the English catalog holds the text.
  const labels = [...source.matchAll(/copy\.setAttribute\("aria-label", t\("([^"]+)"\)\);/g)].map(
    (match) => uiCatalogs.en[match[1] as keyof typeof uiCatalogs.en],
  );
  const [copy, copied, failed] = labels;
  if (labels.length !== 3 || !copy || !copied || !failed) {
    throw new Error(`Expected three toast copy labels in ${TOAST_SOURCE}`);
  }
  const values: readonly [string, string, string][] = [
    ["successMs", timing.successMs, "Double"],
    ["errorMs", timing.errorMs, "Double"],
    ["swipeVelocity", timing.swipeVelocity, "Double"],
    ["swipeDistance", timing.swipeDistance, "CGFloat"],
    ["swipeFade", timing.swipeFade, "CGFloat"],
    ["copyConfirmMs", String(COPY_CONFIRM_MS), "Double"],
  ];
  return [
    "/// Toast behaviour from the side panel's `shared/dom.ts`: tone lifetimes in ms, the",
    "/// swipe-dismiss thresholds (px/ms and px), the copy glyph's confirmation time, and its labels.",
    "enum BrambleToast {",
    ...values.map(([name, value, type]) => `    static let ${name}: ${type} = ${value}`),
    `    static let copyLabel = "${copy}"`,
    `    static let copiedLabel = "${copied}"`,
    `    static let copyFailedLabel = "${failed}"`,
    "}",
    "",
  ];
};

/** The same tone lifetimes and swipe thresholds, in Kotlin (px read as dp, as iOS reads them as pt). */
export const renderKotlinToast = (source: string): string[] => {
  const timing = toastTimings(source);
  return [
    "/** Toast behaviour from the side panel's `shared/dom.ts`: tone lifetimes, swipe-dismiss thresholds. */",
    "object BrambleToast {",
    `    const val successMs = ${timing.successMs}L`,
    `    const val errorMs = ${timing.errorMs}L`,
    "",
    "    /** Release speed, in dp per ms, past which a drag dismisses. */",
    `    const val swipeVelocity = ${timing.swipeVelocity}f`,
    `    val swipeDistance = ${timing.swipeDistance}.dp`,
    `    val swipeFade = ${timing.swipeFade}.dp`,
    "}",
    "",
  ];
};
