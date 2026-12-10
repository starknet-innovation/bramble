/**
 * Issue 1135: a browser that never answers `getDevices()` left the side panel
 * on "Finding your Ledger" with nothing sent to the device. The granted-device
 * lookup is bounded, and no answer reads as no granted device, so the panel
 * offers Connect instead of waiting forever.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { ledgerConnector } from "@bramble/ledger-browser/connector";

const nav = navigator as unknown as Record<string, unknown>;
const scope = globalThis as { window?: unknown };
const previousWindow = scope.window;

const setNav = (key: "usb" | "hid", value: unknown): void => {
  Object.defineProperty(nav, key, { configurable: true, value, writable: true });
};

const unanswered = () => ({
  addEventListener() {
    return undefined;
  },
  getDevices: () => new Promise<never>(() => undefined),
  removeEventListener() {
    return undefined;
  },
});

const timed = async <T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> => {
  const started = performance.now();
  const value = await run();
  return { ms: performance.now() - started, value };
};

afterEach(() => {
  delete nav["usb"];
  delete nav["hid"];
  scope.window = previousWindow;
});

describe("a browser that never answers the granted-device lookup", () => {
  test("lists no device within one budget, for both families at once", async () => {
    scope.window = globalThis;
    setNav("usb", unanswered());
    setNav("hid", unanswered());

    const { ms, value } = await timed(
      () => ledgerConnector.listConnected?.() ?? Promise.resolve([]),
    );

    expect(value).toEqual([]);
    // One 2 s budget, not one per family.
    expect(ms).toBeLessThan(3_500);
  }, 10_000);

  test("a silent reconnect finds nothing rather than hanging", async () => {
    scope.window = globalThis;
    setNav("usb", unanswered());
    setNav("hid", unanswered());

    expect(await ledgerConnector.openConnected()).toBeNull();
  }, 10_000);
});
