/**
 * `client` lines: `createFeatureFlagClient` over a scripted store, clock and fetch, through the
 * fallback order. Each case seeds the store, then runs steps: `refresh` (its outcome, and the
 * request when it fetched, answered by the step's `answer`) and `snapshot` (the extension's whole
 * snapshot). `after` is the store at the end. A `production` case runs the build's own catalog,
 * keys and URL; the rest run the test catalog under the fixture's publisher.
 */
import { BUNDLED_FLAGS, FEATURE_FLAG_URL, TRUSTED_FLAG_KEYS } from "@bramble/flags/catalog";
import { MAX_FLAG_DOCUMENT_BYTES } from "@bramble/flags/contract";
import { FEATURE_FLAG_BUCKET_KEY, FEATURE_FLAG_STORE_KEY } from "@bramble/flags/state";
import { importTrustedFlagKeys } from "@bramble/flags/verify";
import { createMemoryStore, type KeyValueStore } from "@bramble/store/kv";
import {
  createFeatureFlagClient,
  FEATURE_FLAG_REFRESH_MS,
} from "../../apps/extension/src/background/flags/feature-flag-client";
import { NOW, payload, stamp } from "../../packages/features/flags/tests/support/flag-fixture";
import { TEST_CATALOG } from "./evaluate";
import type { Publisher } from "./publisher";

const MIN = 60_000;
// The extension's own limits, so the boundary cases move with them.
const THROTTLE = FEATURE_FLAG_REFRESH_MS;
const CAP = MAX_FLAG_DOCUMENT_BYTES;
const DAY = 86_400_000;

type Answer =
  | { readonly status: number; readonly body?: string; readonly bodyHex?: string }
  | "fail";
type Step =
  | {
      readonly op: "refresh";
      readonly at: number;
      readonly force: boolean;
      readonly answer?: Answer | undefined;
    }
  | { readonly op: "snapshot"; readonly at: number; readonly chain: string | null };
type Case = {
  readonly name: string;
  readonly production?: boolean;
  readonly version: string | null;
  readonly draw: number;
  readonly stored?: { readonly state?: unknown; readonly bucket?: unknown };
  /** How many reads of each record throw before reads succeed. */
  readonly failGets?: { readonly state?: number; readonly bucket?: number };
  readonly failWrites?: boolean;
  readonly steps: readonly Step[];
};

const refresh = (at: number, answer?: Answer, force = false): Step => ({
  answer,
  at,
  force,
  op: "refresh",
});
const snapshot = (at: number, chain: string | null = "SN_MAIN"): Step => ({
  at,
  chain,
  op: "snapshot",
});
const state = (document: string | null, sequence: number, checkedAt = NOW - DAY) => ({
  checkedAt,
  document,
  schemaVersion: 1,
  sequence,
});

const cases = async (main: Publisher): Promise<Case[]> => {
  const kills = { "test.kill": { enabled: false }, "test.local": { enabled: false } };
  const doc = (sequence: number, flags: Record<string, unknown> = kills, extra = {}) =>
    main.sign(payload({ flags, sequence, ...extra }));
  const five = await doc(5);
  const ok = (body: string): Answer => ({ body, status: 200 });
  const expiry = Date.parse(payload()["expiresAt"] as string);
  const toggles = {
    "test.toggle": { enabled: true, rollout: 5000 },
    "test.toggleon": { chains: ["SN_SEPOLIA"], enabled: true, minVersion: "1.2.0" },
  };
  return [
    {
      name: "a fresh install accepts a document and throttles the next refresh",
      version: "1.2.0",
      draw: 42,
      steps: [
        snapshot(NOW),
        refresh(NOW, ok(five)),
        snapshot(NOW),
        refresh(NOW + 29 * MIN),
        refresh(NOW + THROTTLE - 1),
        refresh(NOW + THROTTLE, "fail"),
        refresh(NOW + 31 * MIN, ok(five), true),
        snapshot(NOW + 31 * MIN, null),
      ],
    },
    {
      name: "an expired document keeps only its kills",
      version: null,
      draw: 42,
      steps: [
        refresh(NOW, ok(await doc(5, { ...kills, ...toggles }))),
        snapshot(expiry - 1),
        snapshot(expiry),
      ],
    },
    {
      name: "a lower sequence is refused and a higher one replaces",
      version: "1.2.0",
      draw: 7,
      stored: { state: state(five, 5) },
      steps: [
        snapshot(NOW),
        refresh(NOW, ok(await doc(4, {}))),
        snapshot(NOW),
        refresh(NOW, ok(await doc(6, toggles)), true),
        snapshot(NOW, "SN_SEPOLIA"),
      ],
    },
    {
      name: "a tampered stored copy keeps its floor and nothing else",
      version: null,
      draw: 7,
      stored: { state: state(five.replace('"test.kill"', '"test.kilm"'), 5) },
      steps: [
        snapshot(NOW),
        refresh(NOW, ok(await doc(4)), true),
        refresh(NOW, ok(five), true),
        snapshot(NOW),
      ],
    },
    {
      name: "a stored copy whose key this build dropped",
      production: true,
      version: null,
      draw: 7,
      stored: {
        state: state(
          await main.sign(payload({ flags: { "swap.enabled": { enabled: false } } })),
          5,
        ),
      },
      steps: [
        snapshot(NOW),
        refresh(NOW + 31 * MIN, ok(await main.sign(payload({ sequence: 4 })))),
      ],
    },
    {
      name: "the production build refuses a document no bundled key signed",
      production: true,
      version: "1.2.0",
      draw: 7,
      steps: [
        refresh(NOW, ok(await main.sign(payload()))),
        snapshot(NOW),
        refresh(NOW, { status: 404, body: "" }, true),
      ],
    },
    {
      name: "a stored copy the clock has moved back before keeps its kills while loaded",
      version: "1.2.0",
      draw: 7,
      stored: {
        state: state(
          await doc(5, { ...kills, ...toggles }, { issuedAt: stamp(NOW + DAY) }),
          5,
          NOW + 2 * DAY,
        ),
      },
      steps: [
        snapshot(NOW),
        snapshot(NOW + 2 * DAY),
        refresh(NOW + 2 * DAY, "fail"),
        refresh(NOW + 2 * DAY + THROTTLE - MIN),
      ],
    },
    {
      name: "a malformed stored record reads as a fresh install",
      version: null,
      draw: 7,
      stored: { state: { ...state(five, 5), extra: true } },
      steps: [snapshot(NOW), refresh(NOW, ok(await doc(1)))],
    },
    {
      name: "a stored record with a string sequence is malformed",
      version: null,
      draw: 7,
      stored: { state: { ...state(five, 5), sequence: "5" } },
      steps: [refresh(NOW, ok(await doc(1)))],
    },
    {
      name: "a stored check time in the future is clamped to now",
      version: null,
      draw: 7,
      stored: { state: state(five, 5, NOW + DAY) },
      steps: [refresh(NOW), refresh(NOW + THROTTLE, ok(five))],
    },
    {
      name: "an unreadable store applies and fetches nothing, then is read again",
      version: null,
      draw: 7,
      stored: { state: state(five, 5) },
      failGets: { state: 2 },
      steps: [
        snapshot(NOW),
        refresh(NOW, undefined, true),
        snapshot(NOW),
        refresh(NOW, ok(await doc(4)), true),
      ],
    },
    {
      name: "failed writes leave the accepted document in memory",
      version: null,
      draw: 7,
      failWrites: true,
      steps: [refresh(NOW, ok(five)), snapshot(NOW)],
    },
    {
      name: "what the transport hands back",
      version: null,
      draw: 7,
      steps: [
        refresh(NOW, { status: 500, body: five }),
        refresh(NOW, { status: 204, body: "" }, true),
        refresh(NOW, ok(five.padEnd(CAP + 1, " ")), true),
        refresh(
          NOW,
          {
            status: 200,
            bodyHex: Buffer.concat([
              Buffer.from(five.trimEnd().padEnd(CAP - 2, " ")),
              Buffer.from([0xff, 0xff]),
            ]).toString("hex"),
          },
          true,
        ),
        refresh(NOW, ok(`﻿${five}`), true),
        snapshot(NOW),
      ],
    },
    {
      name: "a rollout without a stored or drawable bucket keeps its default",
      version: "1.2.0",
      draw: 10_000,
      steps: [
        refresh(
          NOW,
          ok(
            await doc(5, {
              "test.kill": { enabled: false },
              "test.toggleon": { enabled: true, rollout: 0 },
              "test.toggle": { enabled: true, rollout: 10_000 },
            }),
          ),
        ),
        snapshot(NOW),
      ],
    },
    {
      name: "a stored bucket is used",
      version: "1.2.0",
      draw: 9999,
      stored: { bucket: 3 },
      steps: [refresh(NOW, ok(await doc(5, toggles))), snapshot(NOW, "SN_SEPOLIA")],
    },
    {
      name: "an invalid stored bucket is redrawn and stored",
      version: "1.2.0",
      draw: 9999,
      stored: { bucket: 10_000 },
      steps: [refresh(NOW, ok(await doc(5, toggles))), snapshot(NOW, "SN_SEPOLIA")],
    },
    {
      name: "an unreadable bucket is redrawn",
      version: "1.2.0",
      draw: 1,
      stored: { bucket: 3 },
      failGets: { bucket: 1 },
      steps: [snapshot(NOW), snapshot(NOW)],
    },
  ];
};

const scripted = (c: Case) => {
  const memory = createMemoryStore();
  const fails = { ...c.failGets };
  const keyOf = (key: string) =>
    (key === FEATURE_FLAG_STORE_KEY ? "state" : "bucket") as "state" | "bucket";
  const store: KeyValueStore = {
    async get(key) {
      const left = fails[keyOf(key)] ?? 0;
      if (left > 0) {
        fails[keyOf(key)] = left - 1;
        throw new Error("unreadable");
      }
      return memory.get(key);
    },
    remove: (key) => memory.remove(key),
    async set(key, value) {
      if (c.failWrites) throw new Error("unwritable");
      return memory.set(key, value);
    },
  };
  return { memory, store };
};

const runCase = async (c: Case, main: Publisher) => {
  const { memory, store } = scripted(c);
  if (c.stored?.state !== undefined)
    await memory.set(FEATURE_FLAG_STORE_KEY, c.stored.state as never);
  if (c.stored?.bucket !== undefined)
    await memory.set(FEATURE_FLAG_BUCKET_KEY, c.stored.bucket as never);
  let clock = NOW;
  let answer: Answer | undefined;
  let request: unknown = null;
  let unanswered = false;
  const client = createFeatureFlagClient({
    drawBucket: () => c.draw,
    async fetch(url, init) {
      const { signal: _signal, ...rest } = init;
      request = { init: rest, url };
      if (answer === undefined) unanswered = true;
      if (answer === undefined || answer === "fail") throw new Error("transport failed");
      const body = answer.bodyHex === undefined ? answer.body : Buffer.from(answer.bodyHex, "hex");
      return new Response(body, { status: answer.status });
    },
    now: () => clock,
    store,
    version: c.version,
    ...(c.production
      ? {}
      : {
          catalog: TEST_CATALOG,
          trustedKeys: () => importTrustedFlagKeys({ [main.keyId]: main.publicKey }),
        }),
  });
  const steps = [];
  for (const step of c.steps) {
    clock = step.at;
    if (step.op === "snapshot") {
      steps.push({ ...step, out: await client.snapshot(step.chain) });
      continue;
    }
    answer = step.answer;
    request = null;
    const out = await client.refresh({ force: step.force });
    if (unanswered || (step.answer !== undefined && request === null)) {
      throw new Error(`${c.name}: a fetch and its answer do not pair`);
    }
    steps.push({ ...step, out, request });
  }
  const after = {
    bucket: (await memory.get(FEATURE_FLAG_BUCKET_KEY)) ?? null,
    state: (await memory.get(FEATURE_FLAG_STORE_KEY)) ?? null,
  };
  return {
    block: "client",
    name: c.name,
    catalog: c.production ? BUNDLED_FLAGS : TEST_CATALOG,
    keys: c.production ? TRUSTED_FLAG_KEYS : { [main.keyId]: main.publicKey },
    url: FEATURE_FLAG_URL,
    version: c.version,
    draw: c.draw,
    stored: { bucket: c.stored?.bucket ?? null, state: c.stored?.state ?? null },
    failGets: { bucket: c.failGets?.bucket ?? 0, state: c.failGets?.state ?? 0 },
    failWrites: c.failWrites ?? false,
    steps,
    after,
  };
};

/** One `client` line per case. */
export const clientRows = async (main: Publisher): Promise<unknown[]> => {
  const rows = [];
  for (const c of await cases(main)) rows.push(await runCase(c, main));
  return rows;
};
