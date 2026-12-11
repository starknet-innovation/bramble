/**
 * Settings > Quantum protection (issue 1140): the client refuses malformed
 * replies, the screen renders only what the background answered, and the
 * turn-on goes signing → frozen fee review → confirm → waiting for the chain,
 * showing "on" only once the background reads it back from the chain. A lost
 * submission shows "status unknown", never a retry.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SubmissionUnknownError } from "@bramble/wallet-protocol/submission-unknown";
import type { WalletStatus } from "../../../../src/popup/responses/responses";
import {
  emptyRenderCache,
  updateRenderScope,
} from "../../../../src/sidepanel/app/rendering/render-cache";
import { hydrateQuantum } from "../../../../src/sidepanel/app/sync/hydrate-quantum";
import {
  bindQuantumProtection,
  QUANTUM_POLL,
  type QuantumProtectionUiDeps,
} from "../../../../src/sidepanel/journeys/settings/quantum-protection-bind";
import {
  createQuantumProtectionClient,
  type QuantumStatus,
} from "../../../../src/sidepanel/journeys/settings/quantum-protection-runtime";
import {
  type QuantumProtectionState,
  quantumProtectionFlow,
} from "../../../../src/sidepanel/journeys/settings/quantum-protection-ui";
import { settingsScreen } from "../../../../src/sidepanel/journeys/settings/settings-views";
import { registerDom, unregisterDom } from "../../../support/groups-harness";

beforeAll(registerDom);
afterAll(unregisterDom);
beforeEach(() => document.body.replaceChildren());

const status: WalletStatus = {
  accountCount: 1,
  accounts: [],
  activeAccountId: null,
  hasVault: true,
  locked: false,
  network: "Starknet Sepolia",
  networkId: "SN_SEPOLIA",
  networks: [{ id: "SN_SEPOLIA", name: "Starknet Sepolia" }],
  ready: true,
};

const FEE = { overallFee: "1000000000000000000", unit: "FRI" } as const;
const HASH = "0x1234abcd";
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("quantum protection client", () => {
  const client = (reply: unknown) => createQuantumProtectionClient(async () => reply);

  test("reads every status the background can answer", async () => {
    for (const quantum of [
      { kind: "on", scheme: 2 },
      { kind: "off", scheme: 1 },
      { kind: "imported", scheme: 1 },
      { kind: "unavailable" },
      { kind: "unknown" },
    ]) {
      expect(await client({ ok: true, quantum }).loadQuantumStatus()).toEqual(
        quantum as QuantumStatus,
      );
    }
  });

  test("refuses malformed status, preparation and submission replies", async () => {
    for (const quantum of [
      { kind: "on", scheme: 3 },
      { kind: "on" },
      { kind: "unknown", scheme: 1 },
      { kind: "protected", scheme: 1 },
    ]) {
      await expect(client({ ok: true, quantum }).loadQuantumStatus()).rejects.toThrow();
    }
    await expect(
      client({ ok: true, quantum: { kind: "on", scheme: 1 }, x: 1 }).loadQuantumStatus(),
    ).rejects.toThrow();
    await expect(
      client({
        ok: true,
        quantumPreparation: { id: "a", reviewedFee: { overallFee: "x" }, scheme: 1 },
      }).prepareQuantumProtection(1),
    ).rejects.toThrow();
    await expect(
      client({
        ok: true,
        quantumPreparation: { id: "x".repeat(201), reviewedFee: FEE, scheme: 1 },
      }).prepareQuantumProtection(1),
    ).rejects.toThrow();
    await expect(
      client({ ok: true, transactionHash: "nope" }).turnOnQuantumProtection("a"),
    ).rejects.toThrow();
  });

  test("sends the exact messages and returns the validated values", async () => {
    const sent: unknown[] = [];
    const replies: unknown[] = [
      { ok: true, quantumPreparation: { id: "acct:2", reviewedFee: FEE, scheme: 2 } },
      { ok: true, transactionHash: HASH },
    ];
    const live = createQuantumProtectionClient(async (message) => {
      sent.push(message);
      return replies.shift();
    });
    expect(await live.prepareQuantumProtection(2)).toEqual({ fee: FEE, id: "acct:2", scheme: 2 });
    expect(await live.turnOnQuantumProtection("acct:2")).toBe(HASH);
    expect(sent).toEqual([
      { scheme: 2, type: "wallet.quantumPrepare" },
      { preparationId: "acct:2", type: "wallet.quantumExecute" },
    ]);
  });
});

describe("quantum protection screen", () => {
  test("shows the frozen fee on review and only a status while waiting", () => {
    const review = quantumProtectionFlow(status, {
      fee: FEE,
      kind: "review",
      preparationId: "acct:1",
      scheme: 1,
    });
    expect(review).toContain("Estimated fee: 1 STRK");
    expect(review).toContain('id="quantum-confirm"');
    expect(review).toContain('id="quantum-cancel"');
    const waiting = quantumProtectionFlow(status, { kind: "submitted", scheme: 1 });
    expect(waiting).toContain("Waiting for the network to confirm.");
    expect(waiting).not.toContain("quantum-turn-on");
    expect(waiting).not.toContain("quantum-confirm");
  });

  test("Settings lists the screen only while the flag is on", () => {
    expect(settingsScreen(status, null, undefined, false)).not.toContain("Quantum protection");
    expect(settingsScreen(status, null, undefined, true)).toContain("Quantum protection");
  });
});

describe("quantum protection turn-on", () => {
  const harness = (
    initial: QuantumProtectionState,
    wallet: Partial<QuantumProtectionUiDeps["wallet"]>,
  ) => {
    let state = initial;
    let active = status;
    const seen: string[] = [];
    let deployOpened = 0;
    const app = document.createElement("div");
    document.body.append(app);
    const deps: QuantumProtectionUiDeps = {
      app,
      openDeploy: () => {
        deployOpened += 1;
      },
      render: async () => {
        app.innerHTML = quantumProtectionFlow(status, state);
        bindQuantumProtection(deps);
      },
      setState: (next) => {
        state = next;
        seen.push(next.kind);
      },
      state: () => state,
      status: () => active,
      wait: async () => undefined,
      wallet: {
        createQuantumAccount: async () => "SN_SEPOLIA:0x1",
        loadQuantumStatus: async () => ({ kind: "off", scheme: 1 }),
        prepareQuantumProtection: async (scheme) => ({ fee: FEE, id: `acct:${scheme}`, scheme }),
        turnOnQuantumProtection: async () => HASH,
        ...wallet,
      },
    };
    void deps.render(status);
    const switchAccount = (): void => {
      active = { ...status, activeAccountId: "SN_SEPOLIA:0x2" };
      state = { kind: "loading" };
    };
    // Back on the first account, whose screen has reloaded as off.
    const switchBack = (): void => {
      active = status;
      state = { kind: "off", scheme: 1 };
    };
    return {
      app,
      current: () => state,
      deployed: () => deployOpened,
      seen,
      switchAccount,
      switchBack,
    };
  };

  const click = (app: Element, selector: string): void =>
    app.querySelector<HTMLButtonElement>(selector)?.click();

  test("signs, reviews, confirms and shows on only after the chain reads it", async () => {
    let reads = 0;
    const { app, current, seen } = harness(
      { kind: "off", scheme: 1 },
      {
        loadQuantumStatus: async () =>
          ++reads < 3 ? { kind: "off", scheme: 2 } : { kind: "on", scheme: 2 },
      },
    );
    // Where the scheme is chosen, the reader learns the contract is unaudited.
    expect(app.querySelector("[data-quantum-audit]")?.textContent).toBe(
      "The account contract hasn't finished its security audit.",
    );
    click(app, '[data-quantum-scheme="2"]');
    await tick();
    click(app, "#quantum-turn-on");
    await tick();
    expect(current()).toEqual({ fee: FEE, kind: "review", preparationId: "acct:2", scheme: 2 });
    click(app, "#quantum-confirm");
    for (let i = 0; i < 10; i += 1) await tick();
    expect(current()).toEqual({ kind: "on", scheme: 2 });
    expect(reads).toBe(3);
    expect(seen).toEqual(["off", "signing", "review", "signing", "submitted", "on"]);
  });

  test("a chain that never confirms ends in status unknown, not failed", async () => {
    let reads = 0;
    const { app, current } = harness(
      { kind: "off", scheme: 1 },
      {
        loadQuantumStatus: async () => {
          reads += 1;
          return { kind: "off", scheme: 1 };
        },
      },
    );
    click(app, "#quantum-turn-on");
    await tick();
    click(app, "#quantum-confirm");
    for (let i = 0; i < QUANTUM_POLL.attempts * 3; i += 1) await tick();
    expect(current()).toEqual({ kind: "unknown" });
    expect(reads).toBe(QUANTUM_POLL.attempts);
  });

  test("a lost submission is status unknown; a refusal returns to off", async () => {
    const lost = harness(
      { kind: "off", scheme: 1 },
      {
        turnOnQuantumProtection: async () => {
          throw new SubmissionUnknownError("quantum protection status unknown", null);
        },
      },
    );
    click(lost.app, "#quantum-turn-on");
    await tick();
    click(lost.app, "#quantum-confirm");
    for (let i = 0; i < 5; i += 1) await tick();
    expect(lost.current()).toEqual({ kind: "unknown" });

    const refused = harness(
      { kind: "off", scheme: 2 },
      {
        prepareQuantumProtection: async () => {
          throw new Error("Couldn't estimate the network fee, so nothing was signed. Try again.");
        },
      },
    );
    click(refused.app, "#quantum-turn-on");
    for (let i = 0; i < 5; i += 1) await tick();
    expect(refused.current()).toEqual({ kind: "off", scheme: 2 });
  });

  test("create makes a protected account with the chosen scheme, then opens Deploy", async () => {
    const created: unknown[] = [];
    const { app, deployed } = harness(
      { kind: "imported", scheme: 1 },
      {
        createQuantumAccount: async (networkId, scheme) => {
          created.push([networkId, scheme]);
          return "SN_SEPOLIA:0x1";
        },
      },
    );
    expect(app.querySelector("[data-quantum-audit]")?.textContent).toBe(
      "The account contract hasn't finished its security audit.",
    );
    click(app, '[data-quantum-scheme="2"]');
    await tick();
    click(app, "#quantum-create");
    for (let i = 0; i < 5; i += 1) await tick();
    expect(created).toEqual([["SN_SEPOLIA", 2]]);
    expect(deployed()).toBe(1);
  });

  test("a refused create keeps the screen as it was and opens nothing", async () => {
    const { app, current, deployed } = harness(
      { kind: "off", scheme: 1 },
      {
        createQuantumAccount: async () => {
          throw new Error("Quantum protection isn't available for this account");
        },
      },
    );
    click(app, "#quantum-create");
    for (let i = 0; i < 5; i += 1) await tick();
    expect(current()).toEqual({ kind: "off", scheme: 1 });
    expect(deployed()).toBe(0);
  });

  test("cancel drops the preparation and keeps the chosen scheme", async () => {
    const { app, current } = harness(
      { fee: FEE, kind: "review", preparationId: "acct:2", scheme: 2 },
      {},
    );
    click(app, "#quantum-cancel");
    await tick();
    expect(current()).toEqual({ kind: "off", scheme: 2 });
  });

  test("a turn-on's answers are dropped once the panel moves to another account", async () => {
    let prepared: () => void = () => undefined;
    const pending = harness(
      { kind: "off", scheme: 1 },
      {
        prepareQuantumProtection: (scheme) =>
          new Promise((resolve) => {
            prepared = () => resolve({ fee: FEE, id: `acct:${scheme}`, scheme });
          }),
      },
    );
    click(pending.app, "#quantum-turn-on");
    await tick();
    pending.switchAccount();
    prepared();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(pending.current()).toEqual({ kind: "loading" });

    let reads = 0;
    const polling = harness(
      { kind: "off", scheme: 1 },
      {
        loadQuantumStatus: async () => {
          reads += 1;
          return { kind: "on", scheme: 1 };
        },
        turnOnQuantumProtection: async () => {
          polling.switchAccount();
          return HASH;
        },
      },
    );
    click(polling.app, "#quantum-turn-on");
    await tick();
    click(polling.app, "#quantum-confirm");
    for (let i = 0; i < 10; i += 1) await tick();
    expect(polling.current()).toEqual({ kind: "loading" });
    expect(reads).toBe(0);
  });

  test("a turn-on's answers stay dropped after the panel returns to its account", async () => {
    let prepared: () => void = () => undefined;
    const round = harness(
      { kind: "off", scheme: 2 },
      {
        prepareQuantumProtection: (scheme) =>
          new Promise((resolve) => {
            prepared = () => resolve({ fee: FEE, id: `acct:${scheme}`, scheme });
          }),
      },
    );
    click(round.app, "#quantum-turn-on");
    await tick();
    round.switchAccount();
    round.switchBack();
    prepared();
    for (let i = 0; i < 5; i += 1) await tick();
    expect(round.current()).toEqual({ kind: "off", scheme: 1 });

    let refused: (error: Error) => void = () => undefined;
    const cancelled = harness(
      { kind: "off", scheme: 1 },
      {
        prepareQuantumProtection: () =>
          new Promise((_, reject) => {
            refused = reject;
          }),
      },
    );
    click(cancelled.app, "#quantum-turn-on");
    await tick();
    cancelled.switchAccount();
    cancelled.switchBack();
    refused(new Error("node refused"));
    for (let i = 0; i < 5; i += 1) await tick();
    expect(cancelled.current()).toEqual({ kind: "off", scheme: 1 });
    expect(document.querySelector(".toast")).toBeNull();
  });
});

describe("quantum protection hydration", () => {
  const hydrate = (
    cache: ReturnType<typeof emptyRenderCache>,
    read: QuantumStatus,
  ): Promise<void> => {
    const jobs: Promise<void>[] = [];
    hydrateQuantum(
      {
        activeView: "quantum-protection",
        ambient: false,
        cache,
        wallet: {
          loadExperimentalFeatures: async () => {
            throw new Error("not read here");
          },
          loadQuantumStatus: async () => read,
        },
      },
      (load, assign) => {
        jobs.push(load().then(assign));
      },
    );
    return Promise.all(jobs).then(() => undefined);
  };

  // Reads the cache through a call, so an assignment above does not narrow it.
  const shown = (cache: ReturnType<typeof emptyRenderCache>): QuantumProtectionState =>
    cache.quantumProtection;

  test("a refresh keeps the protection type picked on screen", async () => {
    const cache = emptyRenderCache();
    cache.quantumProtection = { kind: "off", scheme: 2 };
    await hydrate(cache, { kind: "off", scheme: 1 });
    expect(shown(cache)).toEqual({ kind: "off", scheme: 2 });
    cache.quantumProtection = { kind: "imported", scheme: 2 };
    await hydrate(cache, { kind: "imported", scheme: 1 });
    expect(shown(cache)).toEqual({ kind: "imported", scheme: 2 });
    await hydrate(cache, { kind: "on", scheme: 1 });
    expect(shown(cache)).toEqual({ kind: "on", scheme: 1 });
  });

  test("starts as loading and resets on an account or network switch", () => {
    const cache = emptyRenderCache();
    expect(shown(cache)).toEqual({ kind: "loading" });
    expect(quantumProtectionFlow(status, cache.quantumProtection)).toContain(
      "Checking this account…",
    );
    expect(quantumProtectionFlow(status, cache.quantumProtection)).not.toContain("Not available");
    cache.quantumProtection = { kind: "submitted", scheme: 2 };
    updateRenderScope(cache, { ...cache.status, activeAccountId: "SN_SEPOLIA:0x2" });
    expect(shown(cache)).toEqual({ kind: "loading" });
    cache.quantumProtection = { kind: "on", scheme: 1 };
    updateRenderScope(cache, {
      ...cache.status,
      networkId: cache.status.networkId === "SN_MAIN" ? "SN_SEPOLIA" : "SN_MAIN",
    });
    expect(shown(cache)).toEqual({ kind: "loading" });
  });
});
