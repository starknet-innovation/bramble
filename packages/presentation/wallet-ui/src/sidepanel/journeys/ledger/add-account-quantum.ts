/**
 * The "Quantum protection" switch on the Add account sheet (issue 1140).
 *
 * It appears only while the `pq.accounts` flag is on; the flag gates this UI
 * and nothing else. Off, the sheet is today's chooser. On, only a new account
 * can be protected, so the other routes step aside and the sheet shows the
 * protection type with the STRK to keep for fees and one control. That control creates the
 * account through `wallet.quantumCreate` (which refuses networks without the
 * post-quantum class, mainnet included) and then opens Deploy, as Settings
 * does. The chooser opens at once; the switch appears when the flag read
 * answers, and a read that fails or stalls keeps it hidden.
 */

import { escapeHtml } from "@bramble/core/html";
import { button, switchControl } from "@bramble/ui-kit/controls";
import { t } from "../../../i18n/messages";
import type { SidepanelWallet } from "../../runtime/runtime";
import { failureTone } from "../../runtime/runtime-errors";
import { errorDetails, showToast } from "../../shared/dom";
import type { QuantumScheme } from "../settings/quantum-protection-runtime";
import { schemeChoice } from "../settings/quantum-protection-ui";

/** How long the sheet waits for the flag before giving up on the switch. */
const QUANTUM_FLAG_WAIT_MS = 1_500;

/** What the chooser renders below its header while the flag is on. */
export type AddAccountQuantumView = {
  readonly markup: string;
  /** True while the switch is on: the chooser then hides its other routes. */
  readonly protectedOn: boolean;
};

/**
 * The switch's state and bindings, owned by the onboarding entry so it
 * survives repaints. `view` is undefined while the flag is off.
 */
export type AddAccountQuantum = {
  readonly bind: (mount: HTMLElement, repaint: () => void) => void;
  /** Reads the flag; resolves true when the switch should now be shown. */
  readonly loadFlag: () => Promise<boolean>;
  /** Hides the switch and clears its choices; each opening starts here. */
  readonly reset: () => void;
  readonly view: () => AddAccountQuantumView | undefined;
};

/** Collaborators: the panel wallet, the active network and the shell's routes. */
export type AddAccountQuantumDeps = {
  /** Closes the Add account overlay. */
  readonly close: () => void;
  readonly networkId: () => string;
  /** Opens Deploy for the protected account just created (it is now active). */
  readonly openDeploy: () => void;
  /** Timer seam for the flag wait; tests pass an immediate one. */
  readonly timeout?: (ms: number) => Promise<void>;
  readonly wallet: Pick<SidepanelWallet, "createQuantumAccount" | "loadExperimentalFeatures">;
};

const defaultTimeout = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The switch and, while it is on, the protection type, its fee hint and the create
 * control. Pure markup from the switch's state, so UI Lab can show each state.
 */
export const addAccountQuantumMarkup = (state: {
  readonly busy: boolean;
  readonly on: boolean;
  readonly scheme: QuantumScheme;
}): string => {
  const { busy, on, scheme } = state;
  const toggle = switchControl({
    attributes: { "data-quantum-switch": true },
    checked: on,
    disabled: busy,
    icon: "shield",
    label: t("settings.quantum.title"),
  });
  if (!on) return toggle;
  return `${toggle}
      <p class="hint">${escapeHtml(t("settings.quantum.newHint"))}</p>
      ${schemeChoice(scheme, busy)}
      ${busy ? `<p class="hint" role="status">${escapeHtml(t("settings.quantum.signing"))}</p>` : ""}
      ${button({
        attributes: { "aria-busy": busy ? "true" : "false", "data-quantum-create": true },
        disabled: busy,
        icon: "plus",
        label: t("settings.quantum.create"),
        variant: "primary",
      })}`;
};

/** Creates the Add account sheet's Quantum protection switch. */
export const createAddAccountQuantum = (deps: AddAccountQuantumDeps): AddAccountQuantum => {
  let shown = false;
  let on = false;
  let busy = false;
  let scheme: QuantumScheme = 1;
  // Each opening of the sheet is a generation: a flag read or a creation that
  // finishes after the sheet was reset belongs to an earlier opening, and its
  // answer is dropped. A creation in flight outlives a reset, so a second one
  // can never start beside it.
  let opening = 0;
  let creating = false;
  // The repaint of the opening on screen now: when a creation from an earlier
  // opening ends, the current controls (disabled while it ran) repaint enabled.
  let currentRepaint: (() => void) | undefined;

  const markup = (): string => addAccountQuantumMarkup({ busy: busy || creating, on, scheme });

  const create = async (mount: HTMLElement, repaint: () => void): Promise<void> => {
    if (creating) return;
    const started = opening;
    creating = true;
    busy = true;
    repaint();
    try {
      await deps.wallet.createQuantumAccount(deps.networkId(), scheme);
    } catch (error) {
      creating = false;
      if (started !== opening) return currentRepaint?.();
      busy = false;
      showToast(errorDetails(error, "add account failed"), failureTone(error), mount);
      repaint();
      return;
    }
    creating = false;
    if (started !== opening) return currentRepaint?.();
    busy = false;
    on = false;
    showToast(t("settings.quantum.created"), "success", mount);
    deps.close();
    deps.openDeploy();
  };

  return {
    bind(mount, repaint) {
      currentRepaint = repaint;
      if (!shown) return;
      mount
        .querySelector<HTMLButtonElement>("[data-quantum-switch]")
        ?.addEventListener("click", () => {
          if (busy) return;
          on = !on;
          repaint();
        });
      mount.querySelectorAll<HTMLButtonElement>("[data-quantum-scheme]").forEach((control) => {
        control.addEventListener("click", () => {
          const next = Number(control.dataset["quantumScheme"]);
          if (busy || (next !== 1 && next !== 2)) return;
          scheme = next;
          repaint();
        });
      });
      mount
        .querySelector<HTMLButtonElement>("[data-quantum-create]")
        ?.addEventListener("click", () => {
          if (!busy && !creating) void create(mount, repaint);
        });
    },
    async loadFlag() {
      const timeout = deps.timeout ?? defaultTimeout;
      const started = opening;
      const answer = await Promise.race([
        Promise.resolve()
          .then(() => deps.wallet.loadExperimentalFeatures())
          .then((features) => features.flags["pq.accounts"] === true)
          .catch(() => false),
        timeout(QUANTUM_FLAG_WAIT_MS).then(() => false),
      ]);
      if (started !== opening) return false;
      shown = answer;
      return shown;
    },
    reset() {
      opening += 1;
      currentRepaint = undefined;
      shown = false;
      on = false;
      busy = false;
      scheme = 1;
    },
    view: () => (shown ? { markup: markup(), protectedOn: on } : undefined),
  };
};
