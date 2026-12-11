/**
 * `bucket`, `draw` and `evaluate` lines: `flagBucket`, the install bucket's rejection sampling
 * (`drawInstallBucket` over a scripted `crypto.getRandomValues`), and `evaluateFlags`,
 * `flagKills` and `killedDefaults` over a test catalog, each payload read by `parseFlagPayload`.
 */
import type { FlagCatalog } from "@bramble/flags/catalog";
import { parseFlagPayload } from "@bramble/flags/contract";
import { evaluateFlags, flagBucket, flagKills, killedDefaults } from "@bramble/flags/evaluate";
import { drawInstallBucket } from "../../apps/extension/src/background/flags/install-bucket";
import { payload } from "../../packages/features/flags/tests/support/flag-fixture";

/** Every remote mode and default, and one flag a user may override. */
export const TEST_CATALOG: FlagCatalog = {
  "test.kill": { enabled: true },
  "test.killoff": { enabled: false, remote: "kill-only" },
  "test.local": { enabled: true, localOverride: true, remote: "kill-only" },
  "test.toggle": { enabled: false, remote: "toggle" },
  "test.toggleon": { enabled: true, remote: "toggle" },
};

const BUCKET_KEYS = ["swap.enabled", "test.kill", "test.toggle", "a.b", "é.x", "😀.x"];
const BUCKETS = [0, 1, 4999, 9999];

/** `flagBucket(key, bucket)`. */
export const bucketRows = (): unknown[] =>
  BUCKET_KEYS.flatMap((key) =>
    BUCKETS.map((bucket) => ({ block: "bucket", key, bucket, out: flagBucket(key, bucket) })),
  );

const DRAWS: readonly (readonly number[])[] = [
  [0],
  [9999],
  [10_000],
  [4_294_959_999],
  [4_294_960_000, 7],
  [4_294_967_295, 4_294_960_000, 12_345],
];

/** `drawInstallBucket` when `crypto.getRandomValues` yields `words` in turn. */
export const drawRows = (): unknown[] => {
  // Leave `crypto` as found: a non-writable own property left behind would break the plain
  // `crypto.getRandomValues = ...` stubs other generators install later in the same process.
  const own = Object.getOwnPropertyDescriptor(crypto, "getRandomValues");
  try {
    return DRAWS.map((words) => {
      const queue = [...words];
      Object.defineProperty(crypto, "getRandomValues", {
        configurable: true,
        writable: true,
        value: (array: Uint32Array) => {
          const word = queue.shift();
          if (word === undefined) throw new Error("draw ran past its words");
          // getRandomValues fills the caller's array in place.
          array.set([word]);
          return array;
        },
      });
      return { block: "draw", words, out: drawInstallBucket() };
    });
  } finally {
    if (own) Object.defineProperty(crypto, "getRandomValues", own);
    else delete (crypto as { getRandomValues?: unknown }).getRandomValues;
  }
};

// The toggle flag's bucket offset, so rollouts land either side of an install.
const toggleAt = (position: number): number =>
  (((position - flagBucket("test.toggle", 0)) % 10_000) + 10_000) % 10_000;

const RULES: readonly Record<string, unknown>[] = [
  { enabled: false },
  { enabled: true },
  { enabled: false, rollout: 0 },
  { enabled: true, rollout: 0 },
  { enabled: true, rollout: 5000 },
  { enabled: true, rollout: 10_000 },
  { enabled: true, minVersion: "1.2.0" },
  { enabled: true, maxVersion: "1.2.0" },
  { enabled: true, maxVersion: "1.10.0", minVersion: "1.9.0" },
  { enabled: false, minVersion: "9.0.0" },
  { chains: ["SN_MAIN"], enabled: true },
  { chains: ["SN_SEPOLIA"], enabled: false },
  { chains: ["SN_MAIN", "SN_SEPOLIA"], enabled: true, minVersion: "1.0.0", rollout: 5000 },
];

const TARGETINGS = [
  { bucket: toggleAt(4999), chain: "SN_MAIN", version: "1.2.0" },
  { bucket: toggleAt(5000), chain: "SN_SEPOLIA", version: "1.10.0" },
  { bucket: null, chain: "SN_MAIN", version: "1.9.5" },
  { bucket: 0, chain: null, version: null },
  { bucket: 9999, chain: "SN_DEVNET", version: "1.2" },
] as const;

/** `evaluateFlags` with one rule on every catalog flag (and an unknown one), per targeting. */
export const evaluateRows = (): unknown[] => {
  const payloads = [
    null,
    ...RULES.map((rule) => ({
      ...payload({
        flags: {
          ...Object.fromEntries(Object.keys(TEST_CATALOG).map((key) => [key, rule])),
          "test.unknown": { enabled: false },
        },
      }),
    })),
    payload({ flags: { "test.kill": { enabled: false }, "test.toggle": { enabled: true } } }),
  ];
  return payloads.flatMap((wire) =>
    TARGETINGS.map((targeting) => {
      const parsed = wire === null ? null : parseFlagPayload(wire);
      const kills = flagKills(TEST_CATALOG, parsed);
      return {
        block: "evaluate",
        catalog: TEST_CATALOG,
        payload: wire,
        targeting,
        values: evaluateFlags(TEST_CATALOG, parsed, targeting),
        kills,
        killedDefaults: killedDefaults(TEST_CATALOG, kills),
      };
    }),
  );
};
