/**
 * Bindings for Settings > Quantum protection (issue 1140): scheme choice,
 * Turn on → frozen fee review → Confirm → waiting for the chain.
 *
 * The panel never decides the account is protected. After the background
 * accepts the transaction, the screen keeps asking `wallet.quantumStatus`,
 * which answers "on" only once the chain shows the new class and scheme and
 * the key matches this wallet's phrase. A turn-on whose outcome is unknown
 * shows "status unknown", never "failed", so nobody pays for it twice. A
 * turn-on belongs to the account and network it started on: once the panel
 * switches away (even if it comes back), or Cancel or a newer turn-on
 * replaces it, its later answers are dropped.
 */
import { SubmissionUnknownError } from "@bramble/wallet-protocol/submission-unknown";
import { t } from "../../../i18n/messages";
import type { WalletStatus } from "../../../popup/responses/responses";
import type { SidepanelWallet } from "../../runtime/runtime";
import { failureTone } from "../../runtime/runtime-errors";
import { errorDetails, showToast } from "../../shared/dom";
import type { QuantumScheme } from "./quantum-protection-runtime";
import type { QuantumProtectionState } from "./quantum-protection-ui";

/** How often, and how many times, the panel re-reads the chain after submitting. */
export const QUANTUM_POLL = { attempts: 40, intervalMs: 3_000 } as const;

/** Collaborators the Quantum protection bindings close over. */
export type QuantumProtectionUiDeps = {
  readonly app: Element | null;
  /** Opens Deploy for the protected account just created (it is now active). */
  readonly openDeploy: () => void;
  readonly render: (status: WalletStatus) => Promise<void>;
  readonly setState: (state: QuantumProtectionState) => void;
  readonly state: () => QuantumProtectionState;
  readonly status: () => WalletStatus;
  /** Timer seam: resolves after `ms`; tests pass an immediate one. */
  readonly wait?: (ms: number) => Promise<void>;
  readonly wallet: Pick<
    SidepanelWallet,
    | "createQuantumAccount"
    | "loadQuantumStatus"
    | "prepareQuantumProtection"
    | "turnOnQuantumProtection"
  >;
};

const defaultWait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const schemeOf = (state: QuantumProtectionState): QuantumScheme =>
  "scheme" in state ? state.scheme : 1;

// True once the panel no longer shows `mine`, the state this operation set: it
// moved to another account or network since `started` (even if it came back,
// which resets the screen), or another step (Cancel, a newer turn-on) replaced it.
const superseded = (
  deps: QuantumProtectionUiDeps,
  started: WalletStatus,
  mine: QuantumProtectionState,
): boolean => {
  const now = deps.status();
  return (
    now.activeAccountId !== started.activeAccountId ||
    now.networkId !== started.networkId ||
    deps.state() !== mine
  );
};

// Re-reads the chain until it shows protection; anything else ends in "unknown".
const awaitProtection = async (
  deps: QuantumProtectionUiDeps,
  started: WalletStatus,
  submitted: QuantumProtectionState,
): Promise<void> => {
  const wait = deps.wait ?? defaultWait;
  for (let attempt = 0; attempt < QUANTUM_POLL.attempts; attempt += 1) {
    await wait(QUANTUM_POLL.intervalMs);
    if (superseded(deps, started, submitted)) return;
    const status = await deps.wallet.loadQuantumStatus().catch(() => null);
    if (superseded(deps, started, submitted)) return;
    if (status?.kind === "on") {
      deps.setState(status);
      showToast(t("settings.quantum.turnedOn"), "success", deps.app);
      await deps.render(deps.status());
      return;
    }
  }
  if (superseded(deps, started, submitted)) return;
  deps.setState({ kind: "unknown" });
  await deps.render(deps.status());
};

const fail = async (
  deps: QuantumProtectionUiDeps,
  error: unknown,
  scheme: QuantumScheme,
  started: WalletStatus,
  mine: QuantumProtectionState,
): Promise<void> => {
  if (superseded(deps, started, mine)) return;
  if (error instanceof SubmissionUnknownError) {
    deps.setState({ kind: "unknown" });
  } else {
    deps.setState({ kind: "off", scheme });
    showToast(errorDetails(error, "quantum protection unavailable"), failureTone(error), deps.app);
  }
  await deps.render(deps.status());
};

const turnOn = async (deps: QuantumProtectionUiDeps, scheme: QuantumScheme): Promise<void> => {
  const started = deps.status();
  const signing: QuantumProtectionState = { kind: "signing", scheme };
  deps.setState(signing);
  await deps.render(deps.status());
  try {
    const preparation = await deps.wallet.prepareQuantumProtection(scheme);
    if (superseded(deps, started, signing)) return;
    deps.setState({
      fee: preparation.fee,
      kind: "review",
      preparationId: preparation.id,
      scheme: preparation.scheme,
    });
    await deps.render(deps.status());
  } catch (error) {
    await fail(deps, error, scheme, started, signing);
  }
};

const confirm = async (deps: QuantumProtectionUiDeps): Promise<void> => {
  const state = deps.state();
  if (state.kind !== "review") return;
  const started = deps.status();
  const signing: QuantumProtectionState = { kind: "signing", scheme: state.scheme };
  deps.setState(signing);
  await deps.render(deps.status());
  try {
    await deps.wallet.turnOnQuantumProtection(state.preparationId);
  } catch (error) {
    await fail(deps, error, state.scheme, started, signing);
    return;
  }
  if (superseded(deps, started, signing)) return;
  const submitted: QuantumProtectionState = { kind: "submitted", scheme: state.scheme };
  deps.setState(submitted);
  await deps.render(deps.status());
  await awaitProtection(deps, started, submitted);
};

// A new protected account: created and made active, then straight to Deploy,
// which reviews its first (post-quantum-signed) deployment fee.
const create = async (deps: QuantumProtectionUiDeps, scheme: QuantumScheme): Promise<void> => {
  const previous = deps.state();
  const started = deps.status();
  const signing: QuantumProtectionState = { kind: "signing", scheme };
  deps.setState(signing);
  await deps.render(deps.status());
  try {
    await deps.wallet.createQuantumAccount(started.networkId, scheme);
  } catch (error) {
    if (superseded(deps, started, signing)) return;
    deps.setState(previous);
    showToast(errorDetails(error, "add account failed"), failureTone(error), deps.app);
    await deps.render(deps.status());
    return;
  }
  deps.setState({ kind: "unknown" });
  showToast(t("settings.quantum.created"), "success", deps.app);
  deps.openDeploy();
};

const onClick = (deps: QuantumProtectionUiDeps, selector: string, run: () => void): void => {
  deps.app?.querySelector<HTMLButtonElement>(selector)?.addEventListener("click", run);
};

/** Binds the scheme choice and the turn-on, confirm, cancel and create controls. */
export const bindQuantumProtection = (deps: QuantumProtectionUiDeps): void => {
  deps.app?.querySelectorAll<HTMLButtonElement>("[data-quantum-scheme]").forEach((control) => {
    control.addEventListener("click", () => {
      const state = deps.state();
      const scheme = Number(control.dataset["quantumScheme"]);
      if ((state.kind !== "off" && state.kind !== "imported") || (scheme !== 1 && scheme !== 2)) {
        return;
      }
      deps.setState({ ...state, scheme });
      void deps.render(deps.status());
    });
  });
  onClick(deps, "#quantum-turn-on", () => void turnOn(deps, schemeOf(deps.state())));
  onClick(deps, "#quantum-confirm", () => void confirm(deps));
  onClick(deps, "#quantum-create", () => void create(deps, schemeOf(deps.state())));
  onClick(deps, "#quantum-cancel", () => {
    deps.setState({ kind: "off", scheme: schemeOf(deps.state()) });
    void deps.render(deps.status());
  });
};
