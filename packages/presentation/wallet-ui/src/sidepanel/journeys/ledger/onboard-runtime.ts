/**
 * Binds the Ledger onboarding controller to the DOM: it owns an overlay (like
 * the sign runtime, outside the shell repaint so an in-flight enumeration is not
 * reset by streaming data), renders the chooser/connect/reading/picker/error
 * states, and wires their controls. `bindTriggers` (re-)wires the in-shell
 * "Connect a Ledger" entry each paint; `start` opens the connect overlay;
 * `startAddAccount` opens the add-account chooser. Device I/O is injected via
 * {@link LedgerConnector} and the on-chain `describe`, so the binder runs under
 * happy-dom with fakes. Markup comes from the escaped onboarding templates,
 * inserted through the audited dom.ts fragment sink.
 */
import type { AccountContractType, LedgerAccountRef } from "@bramble/wallet-model/accounts";
import type { SidepanelWallet } from "../../runtime/runtime";
import { buttonBusy, renderFragment } from "../../shared/dom";
import type { AddAccountQuantum } from "./add-account-quantum";
import {
  createLedgerOnboardController,
  enumerateLedgerPubKeys,
  LEDGER_PAGE_SIZE,
  type LedgerCandidateState,
  type LedgerOnboardAddKind,
  type LedgerOnboardController,
  type LedgerOnboardView,
} from "./onboard-session";
import {
  addAccountChooser,
  importAccountChooser,
  ledgerAccountPicker,
  ledgerConnectPrompt,
  ledgerDevicePicker,
  ledgerOnboardError,
  ledgerReadingPrompt,
} from "./onboard-views";
import type { LedgerConnector } from "./sign-session";

/**
 * Collaborators the onboarding binder needs: the overlay `mount` it owns, the
 * device `connector`, the active `networkId`, an `existingIds` accessor for
 * duplicate detection, a per-candidate on-chain `describe`, the `create` action
 * for a chosen account (given the whole account so its target network is
 * unambiguous even mid-batch), the HD-derive route `addHd`, the import route
 * `openImport`, the panel wallet client (for address derivation), a `refresh`
 * run after a successful add, and an `onCancel` hook run when the user dismisses
 * the overlay.
 *
 * `create` is injected rather than fixed so one runtime serves both entry points:
 * the first-run screen wires it to `createLedgerVault` (a brand-new Ledger-only
 * wallet), while the add-to-existing-wallet entry wires it to `addLedgerAccount`.
 * `onCancel` lets the first-run entry clear its captured setup secret when the
 * overlay is dismissed, so a cancelled setup leaves nothing sensitive in memory.
 */
export type LedgerOnboardRuntimeDeps = {
  readonly addHd: (accountContractType: AccountContractType) => Promise<void>;
  readonly connector: LedgerConnector;
  readonly create: (account: LedgerAccountRef) => Promise<void>;
  readonly describe: (address: string, networkId: string) => Promise<LedgerCandidateState>;
  readonly existingIds: () => ReadonlySet<string>;
  readonly mount: HTMLElement;
  readonly networkId: () => string;
  readonly onCancel: () => void;
  /** The Add account sheet's Quantum protection switch (`pq.accounts` flag). */
  readonly quantum?: AddAccountQuantum;
  readonly openImport: () => void;
  readonly openImportSeed: () => void;
  readonly openFindAccounts: () => void;
  readonly openMultisig: () => void;
  readonly refresh: () => Promise<void>;
  readonly wallet: Pick<SidepanelWallet, "deriveLedgerAccounts">;
};

/**
 * The Ledger onboarding runtime. `start` opens the connect prompt;
 * `startAddAccount` opens the add-account chooser; `bindTriggers` re-wires the
 * in-shell entry control after each paint.
 */
export type LedgerOnboardRuntime = {
  readonly bindTriggers: (app: Element | null) => void;
  /** Repaints the add-account chooser, but only while it is the open view. */
  readonly repaintChooser: () => void;
  readonly start: () => void;
  readonly startAddAccount: () => void;
};

const isAddKind = (value: string | undefined): value is LedgerOnboardAddKind =>
  value === "find-accounts" ||
  value === "import" ||
  value === "import-key" ||
  value === "import-phrase" ||
  value === "ledger" ||
  value === "multisig" ||
  value === "regular" ||
  value === "restore-ready-ledger";

/**
 * Creates the DOM-bound Ledger onboarding runtime. The controller persists
 * across paints so a mid-flow repaint never resets the picker; the overlay is
 * cleared when the flow ends.
 */
export const createLedgerOnboardRuntime = (
  deps: LedgerOnboardRuntimeDeps,
): LedgerOnboardRuntime => {
  const { connector, create, describe, existingIds, mount, networkId, onCancel, refresh, wallet } =
    deps;
  // The runtime's Ledger capability decides whether the chooser offers the
  // Ledger routes at all. It is a UI affordance only: an absent report keeps
  // the routes, matching the connector type's default.
  const ledgerAvailable = connector.isAvailable?.() ?? true;
  let controller: LedgerOnboardController;

  const bindSelection = (): void => {
    for (const input of mount.querySelectorAll<HTMLInputElement>("[data-ledger-toggle]")) {
      input.addEventListener("change", () => {
        const accountId = input.dataset["ledgerToggle"];
        if (accountId) {
          controller.toggle(accountId);
        }
      });
    }
  };

  // Account-group disclosures are re-rendered wholesale on every picker paint,
  // so their open state lives here: the user's explicit choice wins, and a
  // group opens itself the first time detected activity appears in it.
  const openGroups = new Set<string>();
  const autoOpened = new Set<string>();
  const bindGroups = (): void => {
    for (const group of mount.querySelectorAll<HTMLDetailsElement>("[data-account-group]")) {
      const key = group.dataset["accountGroup"] ?? "";
      const detected =
        Number(group.querySelector("[data-detected]")?.getAttribute("data-detected")) > 0;
      if (detected && !autoOpened.has(key)) {
        autoOpened.add(key);
        openGroups.add(key);
      }
      group.open = openGroups.has(key);
      group.addEventListener("toggle", () => {
        if (group.open) {
          openGroups.add(key);
        } else {
          openGroups.delete(key);
        }
      });
    }
  };

  const bindChooser = (): void => {
    for (const button of mount.querySelectorAll<HTMLButtonElement>("[data-add-kind]")) {
      button.addEventListener("click", () => {
        const kind = button.dataset["addKind"];
        if (isAddKind(kind)) {
          controller.choose(kind);
        }
      });
    }
    mount
      .querySelector<HTMLButtonElement>("[data-add-back]")
      ?.addEventListener("click", () => controller.showChooser());
  };

  const bindDevices = (): void => {
    for (const button of mount.querySelectorAll<HTMLButtonElement>("[data-ledger-device]")) {
      button.addEventListener("click", () => {
        const deviceId = button.dataset["ledgerDevice"];
        if (deviceId) {
          controller.chooseDevice(deviceId);
        }
      });
    }
  };

  const bindControls = (): void => {
    mount
      .querySelector<HTMLButtonElement>("[data-ledger-onboard-connect]")
      ?.addEventListener("click", () => controller.connect());
    mount
      .querySelector<HTMLButtonElement>("[data-ledger-onboard-cancel]")
      ?.addEventListener("click", () => controller.cancel());
    // The next page is read silently and lands inside the account groups, which
    // stay closed when nothing in them has activity: open them, and mark the
    // button busy while the device is read, so the click visibly does something.
    const loadMore = mount.querySelector<HTMLButtonElement>("[data-ledger-load-more]");
    loadMore?.addEventListener("click", () => {
      for (const group of mount.querySelectorAll<HTMLDetailsElement>("[data-account-group]")) {
        openGroups.add(group.dataset["accountGroup"] ?? "");
        group.open = true;
      }
      buttonBusy(loadMore, true);
      controller.loadMore();
    });
    mount
      .querySelector<HTMLButtonElement>("[data-ledger-add-selected]")
      ?.addEventListener("click", () => controller.addSelected());
    bindSelection();
    bindChooser();
    bindDevices();
    deps.quantum?.bind(mount, repaintChooser);
  };

  const bodyFor = (view: LedgerOnboardView): string => {
    if (view.kind === "chooser") {
      return addAccountChooser(ledgerAvailable, deps.quantum?.view());
    }
    if (view.kind === "import-chooser") {
      return importAccountChooser(ledgerAvailable, view.phraselessNote);
    }
    if (view.kind === "connect") {
      return ledgerConnectPrompt();
    }
    if (view.kind === "reading") {
      return ledgerReadingPrompt();
    }
    if (view.kind === "devices") {
      return ledgerDevicePicker(view.devices);
    }
    if (view.kind === "picker") {
      return ledgerAccountPicker(
        view.candidates,
        view.selected,
        view.message,
        view.application,
        view.loadingMore,
      );
    }
    return ledgerOnboardError(view.message, view.supportCode);
  };

  let current: LedgerOnboardView | null = null;
  // Redraws the chooser only while it is the open view: a quantum creation that
  // ends after the user moved to another route, or closed the sheet, must not
  // bring the chooser back.
  const repaintChooser = (): void => {
    if (current?.kind === "chooser" && !mount.hidden) controller.showChooser();
  };
  const render = (view: LedgerOnboardView | null): void => {
    current = view;
    if (!view) {
      mount.replaceChildren();
      mount.hidden = true;
      return;
    }
    renderFragment(mount, bodyFor(view));
    mount.hidden = false;
    bindControls();
    bindGroups();
  };

  controller = createLedgerOnboardController({
    addHd: (accountContractType) => deps.addHd(accountContractType),
    connector,
    create,
    derive: (entries, accountContractType, application) =>
      wallet.deriveLedgerAccounts(networkId(), entries, accountContractType, application),
    describe: (account) => describe(account.address, networkId()),
    enumerate: (client, startIndex, readiness, application) =>
      enumerateLedgerPubKeys(client, startIndex, LEDGER_PAGE_SIZE, readiness, application),
    existingIds,
    onCancel,
    openImport: () => deps.openImport(),
    openImportSeed: () => deps.openImportSeed(),
    openFindAccounts: () => deps.openFindAccounts(),
    openMultisig: () => deps.openMultisig(),
    refresh,
    render,
  });

  return {
    bindTriggers(app) {
      app
        ?.querySelector<HTMLButtonElement>("[data-connect-ledger]")
        ?.addEventListener("click", () => controller.start());
    },
    repaintChooser,
    start() {
      controller.start();
    },
    startAddAccount() {
      controller.showChooser();
    },
  };
};
