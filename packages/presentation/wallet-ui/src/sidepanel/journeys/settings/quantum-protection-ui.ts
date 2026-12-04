/**
 * Settings > Quantum protection (issue 1140), shown only while the
 * `pq.accounts` flag is on.
 *
 * Renders what the background answered and nothing more: the screen never
 * calls an account protected on its own, only after the background has read
 * the account's class and scheme back from the chain. A lost reply is "status
 * unknown", never "failed". Imported Argent and Braavos accounts cannot turn
 * protection on in place, so they are offered a new protected account instead.
 */

import { escapeHtml } from "@bramble/core/html";
import { pill } from "@bramble/ui-kit/content";
import { button, segmentedControl } from "@bramble/ui-kit/controls";
import { t } from "../../../i18n/messages";
import type { WalletStatus } from "../../../popup/responses/responses";
import { flowHeader, flowScreen } from "../../shared/parts";

/** Scheme id the account contract stores: 1 SLH-DSA (default), 2 Falcon-512. */
type QuantumScheme = 1 | 2;

/** What the background reported for the active account. */
export type QuantumProtectionState =
  | { readonly kind: "unavailable" }
  | { readonly kind: "imported"; readonly scheme: QuantumScheme }
  | { readonly kind: "off"; readonly scheme: QuantumScheme }
  | { readonly kind: "signing"; readonly scheme: QuantumScheme }
  | { readonly kind: "unknown" }
  | { readonly kind: "on"; readonly scheme: QuantumScheme };

const schemeName = (scheme: QuantumScheme): string =>
  t(scheme === 1 ? "settings.quantum.hashBased" : "settings.quantum.lattice");

const schemeFee = (scheme: QuantumScheme): string =>
  t(scheme === 1 ? "settings.quantum.feeSlh" : "settings.quantum.feeFalcon");

const schemeChoice = (selected: QuantumScheme, disabled: boolean): string =>
  `<div class="stack-tight">
    ${segmentedControl(
      t("settings.quantum.schemeLabel"),
      ([1, 2] as const).map((scheme) => ({
        attributes: { "data-quantum-scheme": String(scheme) },
        disabled,
        label: schemeName(scheme),
        pressed: scheme === selected,
      })),
    )}
    <span class="hint">${escapeHtml(schemeFee(selected))}</span>
  </div>`;

const body = (state: QuantumProtectionState): string => {
  switch (state.kind) {
    case "unavailable":
      return `<p class="hint">${escapeHtml(t("settings.quantum.unavailable"))}</p>`;
    case "unknown":
      return `<p class="hint" role="status">${escapeHtml(t("settings.quantum.unknown"))}</p>`;
    case "on":
      return pill(t("settings.quantum.on", { scheme: schemeName(state.scheme) }), {
        icon: "shield",
      });
    case "imported":
      return `<p class="hint">${escapeHtml(t("settings.quantum.importedHint"))}</p>
        ${schemeChoice(state.scheme, false)}
        ${button({
          attributes: { id: "quantum-create" },
          icon: "plus",
          label: t("settings.quantum.create"),
          variant: "primary",
        })}`;
    case "off":
    case "signing": {
      const signing = state.kind === "signing";
      return `<p class="hint">${escapeHtml(t("settings.quantum.hint"))}</p>
        ${schemeChoice(state.scheme, signing)}
        ${
          signing
            ? `<p class="hint" role="status">${escapeHtml(t("settings.quantum.signing"))}</p>`
            : ""
        }
        ${button({
          attributes: { "aria-busy": signing ? "true" : "false", id: "quantum-turn-on" },
          disabled: signing,
          icon: "shield",
          label: t("settings.quantum.turnOn"),
          variant: "primary",
        })}`;
    }
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
};

/** Renders the Quantum protection screen from the background's answer. */
export const quantumProtectionFlow = (
  status: WalletStatus,
  state: QuantumProtectionState,
): string =>
  flowHeader(t("settings.quantum.title"), status) +
  flowScreen("quantum-protection", `<section class="section stack">${body(state)}</section>`);
