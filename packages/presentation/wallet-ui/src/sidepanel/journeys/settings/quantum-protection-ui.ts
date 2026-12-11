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
import type { FeeEstimate } from "@bramble/starknet/fee-bounds";
import { pill } from "@bramble/ui-kit/content";
import { button, segmentedControl } from "@bramble/ui-kit/controls";
import { t } from "../../../i18n/messages";
import type { WalletStatus } from "../../../popup/responses/responses";
import { flowHeader, flowScreen } from "../../shared/parts";
import { estimatedFeeText } from "../../shared/review-render";
import type { QuantumScheme, QuantumStatus } from "./quantum-protection-runtime";

/**
 * What the screen shows: nothing read yet for this account and network, the
 * background's answer, or a step of the turn-on this panel is driving
 * (signing, the frozen fee to confirm, then waiting for the chain to show the
 * new class and scheme).
 */
export type QuantumProtectionState =
  | { readonly kind: "loading" }
  | QuantumStatus
  | { readonly kind: "signing"; readonly scheme: QuantumScheme }
  | {
      readonly fee: FeeEstimate;
      readonly kind: "review";
      readonly preparationId: string;
      readonly scheme: QuantumScheme;
    }
  | { readonly kind: "submitted"; readonly scheme: QuantumScheme };

const schemeName = (scheme: QuantumScheme): string =>
  t(scheme === 1 ? "settings.quantum.hashBased" : "settings.quantum.lattice");

const schemeFee = (scheme: QuantumScheme): string =>
  t(scheme === 1 ? "settings.quantum.feeSlh" : "settings.quantum.feeFalcon");

/**
 * The protection-type choice, the STRK to keep for its fee and the audit
 * status, shared by Settings and the Add account sheet so the copy lives in one
 * place: wherever a scheme is chosen, the reader learns the account contract
 * is not yet audited (issue 1141). Each segment carries `data-quantum-scheme`;
 * the caller binds the clicks.
 */
export const schemeChoice = (selected: QuantumScheme, disabled: boolean): string =>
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
    <span class="hint" data-quantum-audit>${escapeHtml(t("settings.quantum.audit"))}</span>
  </div>`;

const body = (state: QuantumProtectionState): string => {
  switch (state.kind) {
    case "loading":
      return `<p class="hint" role="status">${escapeHtml(t("settings.quantum.loading"))}</p>`;
    case "unavailable":
      return `<p class="hint">${escapeHtml(t("settings.quantum.unavailable"))}</p>`;
    case "unknown":
      return `<p class="hint" role="status">${escapeHtml(t("settings.quantum.unknown"))}</p>`;
    case "review":
      return `<p class="hint">${escapeHtml(schemeName(state.scheme))}</p>
        <p>${escapeHtml(estimatedFeeText(state.fee))}</p>
        <div class="stack-tight">
          ${button({ attributes: { id: "quantum-cancel" }, label: t("settings.quantum.cancel"), variant: "secondary" })}
          ${button({ attributes: { id: "quantum-confirm" }, icon: "shield", label: t("settings.quantum.confirm"), variant: "primary" })}
        </div>`;
    case "submitted":
      return `<p class="hint" role="status">${escapeHtml(t("settings.quantum.submitted"))}</p>`;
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
        })}
        ${button({
          attributes: { id: "quantum-create" },
          disabled: signing,
          icon: "plus",
          label: t("settings.quantum.create"),
          variant: "secondary",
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
