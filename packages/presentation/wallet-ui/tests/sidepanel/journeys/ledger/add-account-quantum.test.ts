/**
 * The Add account sheet's Quantum protection switch (issue 1140): hidden
 * unless the `pq.accounts` flag reads true, today's chooser while off, and
 * while on only the protected-account route, which creates through
 * `wallet.quantumCreate` and then opens Deploy. A failed create leaves the
 * sheet open with the choice intact and never opens Deploy.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type AddAccountQuantumDeps,
  createAddAccountQuantum,
} from "../../../../src/sidepanel/journeys/ledger/add-account-quantum";
import { addAccountChooser } from "../../../../src/sidepanel/journeys/ledger/onboard-views";
import { renderFragment } from "../../../../src/sidepanel/shared/dom";
import { registerDom, unregisterDom } from "../../../support/groups-harness";

beforeAll(registerDom);
afterAll(unregisterDom);
beforeEach(() => document.body.replaceChildren());

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

type Harness = {
  readonly calls: { closed: number; created: Array<[string, number]>; deployed: number };
  readonly mount: HTMLElement;
  readonly quantum: ReturnType<typeof createAddAccountQuantum>;
  readonly repaint: () => void;
};

const harness = (
  flag: () => Promise<boolean>,
  create: (networkId: string, scheme: number) => Promise<string> = async () => "0xacc",
): Harness => {
  const calls = { closed: 0, created: [] as Array<[string, number]>, deployed: 0 };
  const mount = document.createElement("div");
  document.body.append(mount);
  const wallet: AddAccountQuantumDeps["wallet"] = {
    createQuantumAccount: async (networkId, scheme) => {
      calls.created.push([networkId, scheme]);
      return create(networkId, scheme);
    },
    loadExperimentalFeatures: async () =>
      ({ flags: { "pq.accounts": await flag() } }) as unknown as Awaited<
        ReturnType<AddAccountQuantumDeps["wallet"]["loadExperimentalFeatures"]>
      >,
  };
  const quantum = createAddAccountQuantum({
    close: () => {
      calls.closed += 1;
    },
    networkId: () => "SN_SEPOLIA",
    openDeploy: () => {
      calls.deployed += 1;
    },
    timeout: () => new Promise(() => undefined),
    wallet,
  });
  const repaint = (): void => {
    renderFragment(mount, addAccountChooser(true, quantum.view()));
    quantum.bind(mount, repaint);
  };
  return { calls, mount, quantum, repaint };
};

const click = (mount: HTMLElement, selector: string): void => {
  const target = mount.querySelector<HTMLButtonElement>(selector);
  if (!target) throw new Error(`missing ${selector}`);
  target.click();
};

describe("add account quantum switch", () => {
  test("stays hidden while the flag is off, failing or slow", async () => {
    for (const flag of [
      async () => false,
      async () => {
        throw new Error("no reply");
      },
    ]) {
      const h = harness(flag);
      h.quantum.reset();
      expect(await h.quantum.loadFlag()).toBe(false);
      h.repaint();
      expect(h.mount.querySelector("[data-quantum-switch]")).toBeNull();
      expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(4);
    }
    const slow = createAddAccountQuantum({
      close: () => undefined,
      networkId: () => "SN_SEPOLIA",
      openDeploy: () => undefined,
      timeout: async () => undefined,
      wallet: {
        createQuantumAccount: async () => "0x1",
        loadExperimentalFeatures: () => new Promise(() => undefined),
      },
    });
    expect(await slow.loadFlag()).toBe(false);
    expect(slow.view()).toBeUndefined();
  });

  test("off keeps today's routes; on shows only the protected route", async () => {
    const h = harness(async () => true);
    expect(await h.quantum.loadFlag()).toBe(true);
    h.repaint();
    const toggle = h.mount.querySelector("[data-quantum-switch]");
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(4);
    expect(h.mount.querySelector("[data-quantum-create]")).toBeNull();

    click(h.mount, "[data-quantum-switch]");
    expect(h.mount.querySelector("[data-quantum-switch]")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(0);
    expect(h.mount.querySelectorAll("[data-quantum-scheme]").length).toBe(2);
    expect(h.mount.textContent).toContain("Leave at least 2 STRK for the network fee");
    expect(h.mount.textContent).toContain(
      "The account contract hasn't finished its security audit.",
    );

    click(h.mount, "[data-quantum-switch]");
    expect(h.mount.querySelectorAll("[data-add-kind]").length).toBe(4);
  });

  test("creates with the chosen scheme, then closes and opens Deploy", async () => {
    const h = harness(async () => true);
    await h.quantum.loadFlag();
    h.repaint();
    click(h.mount, "[data-quantum-switch]");
    click(h.mount, '[data-quantum-scheme="2"]');
    expect(h.mount.textContent).toContain("Leave at least 2 STRK for the network fee");
    click(h.mount, "[data-quantum-create]");
    await tick();
    expect(h.calls.created).toEqual([["SN_SEPOLIA", 2]]);
    expect(h.calls.closed).toBe(1);
    expect(h.calls.deployed).toBe(1);
  });

  test("a refused create keeps the sheet and the choice, and never opens Deploy", async () => {
    const h = harness(
      async () => true,
      async () => {
        throw new Error("not available on this network");
      },
    );
    await h.quantum.loadFlag();
    h.repaint();
    click(h.mount, "[data-quantum-switch]");
    click(h.mount, "[data-quantum-create]");
    expect(h.mount.querySelector("[data-quantum-create]")?.hasAttribute("disabled")).toBe(true);
    await tick();
    expect(h.calls.created).toEqual([["SN_SEPOLIA", 1]]);
    expect(h.calls.closed).toBe(0);
    expect(h.calls.deployed).toBe(0);
    const create = h.mount.querySelector("[data-quantum-create]");
    expect(create?.hasAttribute("disabled")).toBe(false);
    expect(h.mount.querySelector("[data-quantum-switch]")?.getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  test("reset hides the switch until the next flag read", async () => {
    const h = harness(async () => true);
    await h.quantum.loadFlag();
    h.repaint();
    click(h.mount, "[data-quantum-switch]");
    h.quantum.reset();
    expect(h.quantum.view()).toBeUndefined();
  });
});

describe("an earlier opening's answers are dropped (fix verification)", () => {
  test("a flag read that finishes after a reset does not show the switch", async () => {
    let answer: (value: boolean) => void = () => undefined;
    const h = harness(() => new Promise<boolean>((resolve) => (answer = resolve)));
    h.quantum.reset();
    const stale = h.quantum.loadFlag();
    await tick();
    h.quantum.reset();
    answer(true);
    expect(await stale).toBe(false);
    expect(h.quantum.view()).toBeUndefined();
  });

  test("a creation that finishes after a reset neither closes nor opens Deploy", async () => {
    let finish: () => void = () => undefined;
    const h = harness(
      async () => true,
      () => new Promise<string>((resolve) => (finish = () => resolve("0xacc"))),
    );
    h.quantum.reset();
    await h.quantum.loadFlag();
    h.repaint();
    click(h.mount, "[data-quantum-switch]");
    click(h.mount, "[data-quantum-create]");
    await tick();
    // The sheet closes and opens again while the first creation is in flight.
    h.quantum.reset();
    await h.quantum.loadFlag();
    h.repaint();
    // The new opening stays busy: no second creation can start beside it.
    expect(h.mount.querySelector<HTMLButtonElement>("[data-quantum-switch]")?.disabled).toBe(true);
    finish();
    await tick();
    expect(h.calls.created).toHaveLength(1);
    expect(h.calls.closed).toBe(0);
    expect(h.calls.deployed).toBe(0);
    // Once it ends, the opening on screen repaints with its controls enabled.
    expect(h.mount.querySelector<HTMLButtonElement>("[data-quantum-switch]")?.disabled).toBe(false);
  });

  test("an earlier opening's failed creation re-enables the current controls, silently", async () => {
    let fail: () => void = () => undefined;
    const h = harness(
      async () => true,
      () => new Promise<string>((_resolve, reject) => (fail = () => reject(new Error("refused")))),
    );
    h.quantum.reset();
    await h.quantum.loadFlag();
    h.repaint();
    click(h.mount, "[data-quantum-switch]");
    click(h.mount, "[data-quantum-create]");
    await tick();
    h.quantum.reset();
    await h.quantum.loadFlag();
    h.repaint();
    expect(h.mount.querySelector<HTMLButtonElement>("[data-quantum-switch]")?.disabled).toBe(true);
    fail();
    await tick();
    expect(h.mount.querySelector<HTMLButtonElement>("[data-quantum-switch]")?.disabled).toBe(false);
    expect(document.body.textContent).not.toContain("refused");
    expect(h.calls.closed).toBe(0);
    expect(h.calls.deployed).toBe(0);
  });
});
