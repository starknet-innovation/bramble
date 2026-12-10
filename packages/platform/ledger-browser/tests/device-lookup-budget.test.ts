/**
 * Issue 1135: a browser that never answers `getDevices()` left the side panel
 * on "Finding your Ledger" with nothing sent to the device. The granted-device
 * lookup is bounded, and no answer reads as no granted device, so the panel
 * offers Connect instead of waiting forever. A browser that stays silent gets
 * the full budget once and a short one after that, and any answer ends that.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { ledgerConnector } from "@bramble/ledger-browser/connector";
import { ledgerUSBVendorId } from "@ledgerhq/devices";

const nav = navigator as unknown as Record<string, unknown>;
const scope = globalThis as { window?: unknown };
const previousWindow = scope.window;

const setNav = (key: "usb" | "hid", value: unknown): void => {
  Object.defineProperty(nav, key, { configurable: true, value, writable: true });
};

const deviceApi = (getDevices: () => Promise<readonly unknown[]>) => ({
  addEventListener() {
    return undefined;
  },
  getDevices,
  removeEventListener() {
    return undefined;
  },
});

const unanswered = () => deviceApi(() => new Promise<never>(() => undefined));
const answering = (...devices: readonly unknown[]) => deviceApi(async () => devices);

const ledger = { productName: "Nano S Plus", vendorId: ledgerUSBVendorId };

const list = (): Promise<readonly { readonly label: string }[]> =>
  ledgerConnector.listConnected?.() ?? Promise.resolve([]);

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// The transport's full lookup budget. Elapsed-time bounds below sit well clear
// of it on either side, so a stalled runner does not decide a result.
const FULL_BUDGET_MS = 2_000;

const timed = async <T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> => {
  const started = performance.now();
  const value = await run();
  return { ms: performance.now() - started, value };
};

afterEach(async () => {
  // The transport remembers a family that went unanswered until that family
  // answers. One answered lookup each leaves nothing behind for the next test
  // or test file, including for a budget that has yet to run out.
  setNav("usb", answering());
  setNav("hid", answering());
  await list();
  await nextTask();
  delete nav["usb"];
  delete nav["hid"];
  scope.window = previousWindow;
});

describe("a browser that never answers the granted-device lookup", () => {
  test("lists no device within one budget, for both families at once", async () => {
    scope.window = globalThis;
    setNav("usb", unanswered());
    setNav("hid", unanswered());

    const { ms, value } = await timed(list);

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

  test("gets the full budget once, not again on the next lookup", async () => {
    scope.window = globalThis;
    setNav("usb", unanswered());
    setNav("hid", unanswered());
    await list();

    // Discovery is followed by the silent reconnect, then by Connect.
    const { ms, value } = await timed(() => ledgerConnector.openConnected());

    expect(value).toBeNull();
    expect(ms).toBeLessThan(FULL_BUDGET_MS - 500);
  }, 10_000);

  test("has its Ledger found by the first lookup after it answers again", async () => {
    scope.window = globalThis;
    setNav("usb", unanswered());
    setNav("hid", unanswered());
    await list();

    // WebHID lists the same Ledger at once; the short wait is what lets
    // WebUSB, silent until now, keep its place ahead of it.
    const opened: string[] = [];
    setNav("usb", answering({ ...ledger, open: async () => opened.push("usb") }));
    setNav("hid", answering({ ...ledger, open: async () => opened.push("hid") }));

    // The fake has nothing past `open`, so the session itself is not the point.
    await ledgerConnector.openConnected().catch(() => undefined);
    expect(opened[0]).toBe("usb");
  }, 10_000);

  test("does not go silent again when an older lookup runs out after a newer answer", async () => {
    scope.window = globalThis;
    setNav("usb", unanswered());
    setNav("hid", answering());
    const older = list();
    await nextTask();

    setNav("usb", answering(ledger));
    expect(await list()).toHaveLength(1);
    expect(await older).toEqual([]);

    // Still given the full budget: a silent family would get the short one.
    setNav("usb", unanswered());
    const { ms } = await timed(list);
    expect(ms).toBeGreaterThan(FULL_BUDGET_MS - 500);
  }, 10_000);
});

describe("a Ledger listed over WebUSB", () => {
  test("is not kept waiting for a WebHID lookup that never answers", async () => {
    scope.window = globalThis;
    setNav("usb", answering(ledger));
    setNav("hid", unanswered());

    const { ms, value } = await timed(list);

    expect(value.map((device) => device.label)).toEqual(["Nano S Plus"]);
    expect(ms).toBeLessThan(FULL_BUDGET_MS - 500);
  }, 10_000);
});
