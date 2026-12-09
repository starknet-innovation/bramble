/**
 * Behavioural coverage for the DOM-bound Ledger onboarding runtime under
 * happy-dom, driven with an injected fake connector and wallet: the in-shell
 * trigger opens the connect prompt, connect enumerates and renders the
 * multi-select picker, "Show more" appends the next page of indices, selecting
 * candidates and "Add selected" creates exactly those keyless accounts and
 * dismisses the overlay, and the add-account chooser routes each option to its
 * flow. No WebHID or background is touched.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { LedgerDeviceClient } from "@bramble/ledger-protocol/client";
import {
  createLedgerOnboardRuntime,
  type LedgerOnboardRuntimeDeps,
} from "../../../../src/sidepanel/journeys/ledger/onboard-runtime";
import type { LedgerConnector } from "../../../../src/sidepanel/journeys/ledger/sign-session";
import { registerDom, unregisterDom } from "../../../support/groups-harness";
import { candidateAccount } from "../../../support/ledger-onboard-harness";

beforeAll(registerDom);
afterAll(unregisterDom);

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// A device whose pubkey per index is deterministic, so distinct indices produce
// distinct entries and a page reads exactly its slice of indices.
const enumerateClient: LedgerDeviceClient = {
  getOsVersion: () => Promise.resolve({ targetId: 0x33000004, version: "2.7.1" }),
  getAppVersion: () =>
    Promise.resolve({
      errorMessage: "No errors",
      major: 2,
      minor: 4,
      patch: 0,
      returnCode: 0x9000,
    }),
  getPubKey: (path: string) => {
    const index = Number(path.split("/").at(-1)?.replace(/'.*$/, "") ?? "0");
    return Promise.resolve({
      errorMessage: "No errors",
      publicKey: new Uint8Array([...new Array(31).fill(0), index + 1, ...new Array(32).fill(0)]),
      returnCode: 0x9000,
    });
  },
  signHash: () => Promise.reject(new Error("unused")),
};

const candidate = candidateAccount;

const idOf = (index: number, accountContractType: "argent" | "openzeppelin" = "openzeppelin") =>
  candidate(index, accountContractType).id;

const mountRuntime = (overrides: Partial<LedgerOnboardRuntimeDeps> = {}) => {
  document.body.replaceChildren();
  const mount = document.createElement("div");
  mount.hidden = true;
  document.body.append(mount);
  const app = document.createElement("div");
  const trigger = document.createElement("button");
  trigger.setAttribute("data-connect-ledger", "");
  app.append(trigger);
  document.body.append(app);
  const added: Array<readonly [string, number, string]> = [];
  let refreshed = 0;
  let cancels = 0;
  let hdAdds = 0;
  let imports = 0;
  let seedImports = 0;
  let multisigs = 0;
  const connector: LedgerConnector = {
    openConnected: () => Promise.resolve(null),
    request: () => Promise.resolve({ client: enumerateClient, close: () => Promise.resolve() }),
  };
  const runtime = createLedgerOnboardRuntime({
    addHd: () => {
      hdAdds += 1;
      return Promise.resolve();
    },
    connector,
    create: (account) => {
      added.push([account.networkId, account.derivation.accountIndex, account.publicKeyX]);
      return Promise.resolve();
    },
    describe: () => Promise.resolve({ balance: null, deployed: null, funded: null }),
    existingIds: () => new Set<string>(),
    mount,
    networkId: () => "SN_MAIN",
    onCancel: () => {
      cancels += 1;
    },
    openImport: () => {
      imports += 1;
    },
    openFindAccounts: () => undefined,
    openImportSeed: () => {
      seedImports += 1;
    },
    openMultisig: () => {
      multisigs += 1;
    },
    refresh: () => {
      refreshed += 1;
      return Promise.resolve();
    },
    wallet: {
      deriveLedgerAccounts: (_networkId, entries, accountContractType, application) =>
        Promise.resolve(
          entries.map((entry) => candidate(entry.accountIndex, accountContractType, application)),
        ),
    },
    ...overrides,
  });
  runtime.bindTriggers(app);
  return {
    added,
    app,
    cancels: () => cancels,
    hdAdds: () => hdAdds,
    imports: () => imports,
    seedImports: () => seedImports,
    multisigs: () => multisigs,
    mount,
    refreshed: () => refreshed,
    runtime,
  };
};

const click = (root: ParentNode, selector: string): void => {
  const button = root.querySelector<HTMLButtonElement>(selector);
  if (!button) {
    throw new Error(`missing ${selector}`);
  }
  button.dispatchEvent(new window.Event("click", { bubbles: true }));
};

// Toggles a picker checkbox and fires the change event the runtime listens for.
const check = (root: ParentNode, selector: string): void => {
  const input = root.querySelector<HTMLInputElement>(selector);
  if (!input) {
    throw new Error(`missing ${selector}`);
  }
  input.checked = !input.checked;
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
};

// The trigger opens first-run setup, which reads both paths: per index, one
// Bramble, one Ready and one Braavos row (an unused Argent account at
// Bramble's path stays hidden), so a 5-index page is 15 rows.
const ROWS_PER_PAGE = 15;

const toggleCount = (root: ParentNode): number =>
  root.querySelectorAll("[data-ledger-toggle]").length;

describe("Ledger onboarding runtime (DOM)", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  test("the trigger opens connect, connect renders a page, add-selected creates", async () => {
    const h = mountRuntime();
    click(h.app, "[data-connect-ledger]");
    expect(h.mount.hidden).toBe(false);
    expect(h.mount.querySelector("[data-ledger-onboard-connect]")).not.toBeNull();

    click(h.mount, "[data-ledger-onboard-connect]");
    await tick();
    // One page (5) of selectable candidates rendered.
    expect(toggleCount(h.mount)).toBe(ROWS_PER_PAGE);

    check(h.mount, `[data-ledger-toggle="${idOf(1)}"]`);
    click(h.mount, "[data-ledger-add-selected]");
    await tick();
    expect(h.added).toEqual([["SN_MAIN", 1, candidate(1).publicKeyX]]);
    expect(h.mount.hidden).toBe(true);
    expect(h.refreshed()).toBe(1);
  });

  test('"Show more" appends the next page of indexes (5-9) without refetching', async () => {
    let requests = 0;
    let reconnects = 0;
    const connector: LedgerConnector = {
      openConnected: () => {
        reconnects += 1;
        return Promise.resolve({ client: enumerateClient, close: () => Promise.resolve() });
      },
      request: () => {
        requests += 1;
        return Promise.resolve({ client: enumerateClient, close: () => Promise.resolve() });
      },
    };
    const h = mountRuntime({ connector });
    click(h.app, "[data-connect-ledger]");
    click(h.mount, "[data-ledger-onboard-connect]");
    await tick();
    expect(toggleCount(h.mount)).toBe(ROWS_PER_PAGE);
    expect(h.mount.querySelector(`[data-ledger-toggle="${idOf(4)}"]`)).not.toBeNull();
    expect(h.mount.querySelector(`[data-ledger-toggle="${idOf(5)}"]`)).toBeNull();

    click(h.mount, "[data-ledger-load-more]");
    // With no activity the groups start closed, so the click opens them and
    // marks itself busy; otherwise the appended page would arrive unseen.
    expect(h.mount.querySelector<HTMLButtonElement>("[data-ledger-load-more]")?.disabled).toBe(
      true,
    );
    await tick();
    // Page 2 (indexes 5-9) is appended to the existing page (indexes 0-4).
    expect(toggleCount(h.mount)).toBe(ROWS_PER_PAGE * 2);
    const groups = Array.from(h.mount.querySelectorAll<HTMLDetailsElement>("[data-account-group]"));
    expect(groups.length).toBe(3);
    expect(groups.every((group) => group.open)).toBe(true);
    for (let index = 5; index <= 9; index += 1) {
      expect(h.mount.querySelector(`[data-ledger-toggle="${idOf(index)}"]`)).not.toBeNull();
    }
    // The first page used the gesture-gated picker; "Show more" reconnected the
    // already-granted device silently rather than prompting again.
    expect(requests).toBe(1);
    expect(reconnects).toBe(1);
  });

  test("multiple connected devices render a chooser and open the selected device", async () => {
    let openedId: string | undefined;
    const h = mountRuntime({
      connector: {
        listConnected: () =>
          Promise.resolve([
            { id: "first", label: "Ledger Nano X 1" },
            { id: "second", label: "Ledger Nano X 2" },
          ]),
        openConnected: (deviceId) => {
          openedId = deviceId;
          return Promise.resolve({ client: enumerateClient, close: () => Promise.resolve() });
        },
        request: () => Promise.reject(new Error("no picker expected")),
      },
    });
    click(h.app, "[data-connect-ledger]");
    click(h.mount, "[data-ledger-onboard-connect]");
    await tick();

    expect(h.mount.textContent).toContain("Choose your Ledger");
    expect(h.mount.querySelector('[data-ledger-device="second"]')).not.toBeNull();
    expect(openedId).toBeUndefined();

    click(h.mount, '[data-ledger-device="second"]');
    await tick();
    expect(openedId).toBe("second");
    expect(toggleCount(h.mount)).toBe(ROWS_PER_PAGE);
  });

  test("Add selected adds exactly the checked accounts, in order", async () => {
    const h = mountRuntime();
    click(h.app, "[data-connect-ledger]");
    click(h.mount, "[data-ledger-onboard-connect]");
    await tick();

    check(h.mount, `[data-ledger-toggle="${idOf(2)}"]`);
    check(h.mount, `[data-ledger-toggle="${idOf(0)}"]`);
    click(h.mount, "[data-ledger-add-selected]");
    await tick();
    expect(h.added).toEqual([
      ["SN_MAIN", 0, candidate(0).publicKeyX],
      ["SN_MAIN", 2, candidate(2).publicKeyX],
    ]);
    expect(h.mount.hidden).toBe(true);
  });

  test("start() opens the connect overlay directly", () => {
    const h = mountRuntime();
    h.runtime.start();
    expect(h.mount.hidden).toBe(false);
    expect(h.mount.textContent).toContain("Connect a Ledger");
  });

  test("the connect state renders a cancel control that tears down the overlay", () => {
    const h = mountRuntime();
    h.runtime.start();
    const cancel = h.mount.querySelector<HTMLButtonElement>("[data-ledger-onboard-cancel]");
    expect(cancel).not.toBeNull();

    click(h.mount, "[data-ledger-onboard-cancel]");
    expect(h.mount.hidden).toBe(true);
    expect(h.mount.children.length).toBe(0);
    expect(h.cancels()).toBe(1);
  });

  test("the picker stage is dismissable via its cancel control", async () => {
    const h = mountRuntime();
    click(h.app, "[data-connect-ledger]");
    click(h.mount, "[data-ledger-onboard-connect]");
    await tick();
    expect(toggleCount(h.mount)).toBe(ROWS_PER_PAGE);
    expect(h.mount.querySelector("[data-ledger-onboard-cancel]")).not.toBeNull();

    click(h.mount, "[data-ledger-onboard-cancel]");
    expect(h.mount.hidden).toBe(true);
    expect(h.added).toEqual([]);
    expect(h.cancels()).toBe(1);
  });

  test("startAddAccount shows the chooser and routes each option", async () => {
    const h = mountRuntime();
    h.runtime.startAddAccount();
    expect(h.mount.hidden).toBe(false);
    expect(h.mount.querySelector('[data-add-kind="regular"]')).not.toBeNull();
    expect(h.mount.querySelector('[data-add-kind="ledger"]')).not.toBeNull();
    expect(h.mount.querySelector('[data-add-kind="multisig"]')).not.toBeNull();
    expect(h.mount.querySelector('[data-add-kind="import"]')).not.toBeNull();
    // Restoring a Ready Ledger account is an import, so it lives one level in.
    expect(h.mount.querySelector('[data-add-kind="restore-ready-ledger"]')).toBeNull();
    expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(4);

    // One click routes: the Ledger tile opens the connect prompt directly.
    click(h.mount, '[data-add-kind="ledger"]');
    expect(h.mount.querySelector("[data-ledger-onboard-connect]")).not.toBeNull();

    // The Ready restore reaches the same connect gesture from inside Import.
    h.runtime.startAddAccount();
    click(h.mount, '[data-add-kind="import"]');
    click(h.mount, '[data-add-kind="restore-ready-ledger"]');
    expect(h.mount.querySelector("[data-ledger-onboard-connect]")).not.toBeNull();

    // "Import an existing account" opens the phrase/key chooser; the phrase
    // route dismisses into the seed-import flow, Back returns to the four tiles.
    h.runtime.startAddAccount();
    click(h.mount, '[data-add-kind="import"]');
    expect(h.mount.querySelector('[data-add-kind="import-phrase"]')).not.toBeNull();
    expect(h.mount.querySelector('[data-add-kind="import-key"]')).not.toBeNull();
    click(h.mount, "[data-add-back]");
    expect(h.mount.querySelector('[data-add-kind="regular"]')).not.toBeNull();
    click(h.mount, '[data-add-kind="import"]');
    click(h.mount, '[data-add-kind="import-phrase"]');
    expect(h.mount.hidden).toBe(true);
    expect(h.seedImports()).toBe(1);
    expect(h.imports()).toBe(0);

    // "Regular account" derives an HD account, then dismisses on success.
    h.runtime.startAddAccount();
    click(h.mount, '[data-add-kind="regular"]');
    await tick();
    expect(h.hdAdds()).toBe(1);
    expect(h.mount.hidden).toBe(true);
    expect(h.refreshed()).toBe(1);

    h.runtime.startAddAccount();
    click(h.mount, '[data-add-kind="multisig"]');
    expect(h.mount.hidden).toBe(true);
    expect(h.multisigs()).toBe(1);
  });

  test("startAddAccount omits the Ledger route when the connector reports no transport", () => {
    const h = mountRuntime({
      connector: {
        isAvailable: () => false,
        openConnected: () => Promise.resolve(null),
        request: () => Promise.reject(new Error("no device expected")),
      },
    });
    h.runtime.startAddAccount();
    expect(h.mount.hidden).toBe(false);
    expect(h.mount.textContent).toContain("Add a new account");
    expect(h.mount.querySelector('[data-add-kind="ledger"]')).toBeNull();
    expect(h.mount.querySelector('[data-add-kind="regular"]')).not.toBeNull();
    expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(3);
  });

  test("startAddAccount keeps the Ledger route when the connector does not report capability", () => {
    const h = mountRuntime();
    h.runtime.startAddAccount();
    expect(h.mount.querySelector('[data-add-kind="ledger"]')).not.toBeNull();
  });

  test("a phrase-less wallet's regular tile renders the import routes with the reason", async () => {
    const h = mountRuntime({
      addHd: () => Promise.reject(new Error("No recovery phrase stored for this wallet")),
    });
    h.runtime.startAddAccount();
    click(h.mount, '[data-add-kind="regular"]');
    await tick();
    expect(h.mount.querySelector('[role="status"]')?.textContent).toBe(
      "This wallet was set up without a recovery phrase. Import an existing account instead.",
    );
    expect(h.mount.querySelector('[data-add-kind="find-accounts"]')).toBeNull();
    expect(h.mount.querySelector('[data-add-kind="import-phrase"]')).not.toBeNull();
    expect(h.mount.querySelector("[data-ledger-onboard-connect]")).toBeNull();
  });

  test("repaintChooser redraws only while the chooser is the open view", () => {
    const h = mountRuntime();
    h.runtime.repaintChooser();
    expect(h.mount.hidden).toBe(true);
    h.runtime.startAddAccount();
    h.runtime.repaintChooser();
    expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(4);
    click(h.mount, '[data-add-kind="ledger"]');
    h.runtime.repaintChooser();
    expect(h.mount.querySelector("[data-ledger-onboard-connect]")).not.toBeNull();
  });

  test("the quantum switch's repaint never reopens a chooser the user left", () => {
    let repaint: () => void = () => undefined;
    const h = mountRuntime({
      quantum: {
        bind: (_mount, next) => {
          repaint = next;
        },
        loadFlag: async () => false,
        reset: () => undefined,
        view: () => undefined,
      },
    });
    h.runtime.startAddAccount();
    const fromChooser = repaint;
    click(h.mount, '[data-add-kind="ledger"]');
    fromChooser();
    expect(h.mount.querySelector("[data-ledger-onboard-connect]")).not.toBeNull();
    expect(h.mount.querySelector("[data-add-kind]")).toBeNull();
    click(h.mount, "[data-ledger-onboard-cancel]");
    fromChooser();
    expect(h.mount.hidden).toBe(true);
  });
});
