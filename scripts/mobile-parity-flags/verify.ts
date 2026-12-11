/**
 * `canonical`, `base64url`, `keys` and `verify` lines: the encodings bramble-ff signs over, the
 * bundled-key import, and `verifyFlagDocument` over documents signed by the fixture's publishers
 * (one per rejection reason, and the spellings a canonical signature still covers).
 */
import { canonicalBytes, decodeBase64url } from "@bramble/flags/canonical";
import { FEATURE_FLAG_CHANNEL } from "@bramble/flags/catalog";
import { MAX_FLAG_DOCUMENT_BYTES } from "@bramble/flags/contract";
import {
  type FlagVerification,
  importTrustedFlagKeys,
  verifyFlagDocument,
} from "@bramble/flags/verify";
import { NOW, payload, stamp } from "../../packages/features/flags/tests/support/flag-fixture";
import { type Publisher, rawEnvelope } from "./publisher";

const DAY = 86_400_000;
const CAP = MAX_FLAG_DOCUMENT_BYTES;

const CANONICAL_INPUTS: readonly string[] = [
  `{"b":1,"a":[true,false,null],"c":{"z":"x","y":{}}}`,
  `{"｡":1,"😀":2,"Z":3,"a":4,"":5}`,
  `{"a":1,"a":2}`,
  `[1.0, -0, 1e2, 0.5e1, 9007199254740991, -9007199254740991]`,
  `[1.5]`,
  `[9007199254740992]`,
  `[1e400]`,
  `["\\u0000\\u001f\\b\\t\\n\\f\\r\\"\\\\\\/\\u007f\\u2028é😀"]`,
  `"plain"`,
  `null`,
  `${"[".repeat(16)}0${"]".repeat(16)}`,
  `${"[".repeat(17)}0${"]".repeat(17)}`,
  `${'{"a":'.repeat(16)}0${"}".repeat(16)}`,
  `${'{"a":'.repeat(17)}0${"}".repeat(17)}`,
];

const BASE64URL_INPUTS: readonly string[] = [
  "",
  "AA",
  "AAA",
  "AAAA",
  "AB",
  "AAB",
  "A",
  "AA==",
  "AA=",
  "+/8",
  "-_8",
  "a b",
  "csWr6YeIUsfNZ6XqC18YIG9wpkcMYNMLkdhUqrP0Az8",
  "csWr6YeIUsfNZ6XqC18YIG9wpkcMYNMLkdhUqrP0Az9",
];

const hex = (bytes: Uint8Array | null): string | null =>
  bytes === null ? null : Buffer.from(bytes).toString("hex");

/** `canonicalBytes(JSON.parse(input))` and `decodeBase64url(input)`. */
export const encodingRows = (): unknown[] => [
  ...CANONICAL_INPUTS.map((input) => {
    const bytes = canonicalBytes(JSON.parse(input));
    return {
      block: "canonical",
      input,
      out: bytes === null ? null : new TextDecoder().decode(bytes),
    };
  }),
  ...BASE64URL_INPUTS.map((input) => ({
    block: "base64url",
    input,
    out: hex(decodeBase64url(input)),
  })),
];

/** `importTrustedFlagKeys`: the key ids it keeps (none once any entry is malformed). */
export const keyRows = async (main: Publisher): Promise<unknown[]> => {
  const sets: Record<string, string>[] = [
    { [main.keyId]: main.publicKey },
    { [main.keyId]: main.publicKey, "flags-2026-12": main.publicKey },
    { [main.keyId]: main.publicKey, "Flags-Upper": main.publicKey },
    { [main.keyId]: main.publicKey, "-leading": main.publicKey },
    { [main.keyId]: main.publicKey, ["k".repeat(33)]: main.publicKey },
    { [main.keyId]: main.publicKey, short: main.publicKey.slice(0, 42) },
    { [main.keyId]: main.publicKey, padded: `${main.publicKey}=` },
    { [main.keyId]: main.publicKey, long: `${main.publicKey}AAAA` },
    {},
  ];
  const rows = [];
  for (const keys of sets) {
    rows.push({
      block: "keys",
      keys,
      imported: [...(await importTrustedFlagKeys(keys)).keys()].sort(),
    });
  }
  return rows;
};

type Case = {
  readonly name: string;
  readonly text: string;
  readonly now?: number;
  readonly minSequence?: number;
  /** Trusted keys; the main publisher's when absent. */
  readonly keys?: Record<string, string>;
};

const verdict = (v: FlagVerification): unknown =>
  v.ok
    ? { ok: true, payload: v.payload }
    : "expired" in v
      ? { ok: false, payload: v.expired, reason: v.reason }
      : { ok: false, reason: v.reason };

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
// The last character of 64 bytes carries two bits; flipping its lowest sets a padding bit.
const stray = (last: string): string => ALPHABET[ALPHABET.indexOf(last) ^ 1] ?? "B";

// Flips one character of `text` at `index` to another of the same class.
const flip = (text: string, index: number): string =>
  `${text.slice(0, index)}${text[index] === "a" ? "b" : "a"}${text.slice(index + 1)}`;

const cases = async (main: Publisher, other: Publisher): Promise<Case[]> => {
  const ok = await main.sign(payload());
  const sig = JSON.parse(ok).signature as string;
  const withSig = (signature: string) => ok.replace(sig, signature);
  const flags64 = Object.fromEntries(
    Array.from({ length: 64 }, (_, n) => [`f.k${n}`, { enabled: true }]),
  );
  const nested = (depth: number): unknown => (depth === 0 ? 0 : [nested(depth - 1)]);
  const signed = (overrides: Record<string, unknown>) =>
    main.sign(payload(overrides)).then((text) => ({ text }));
  const rule = (value: unknown) => signed({ flags: { "swap.enabled": value } });
  const base = payload();
  const issuedAt = Date.parse(base["issuedAt"] as string);
  const expiresAt = Date.parse(base["expiresAt"] as string);
  return [
    { name: "a valid document", text: ok },
    { name: "the same sequence again is a refetch", text: ok, minSequence: 5 },
    { name: "a lower sequence is a rollback", text: ok, minSequence: 6 },
    { name: "exactly the byte cap", text: ok.padEnd(CAP, " ") },
    { name: "one byte over the cap", text: ok.padEnd(CAP + 1, " ") },
    {
      name: "multi-byte characters over the cap",
      text: ok.padEnd(CAP - 100, " ") + "é".repeat(51),
    },
    { name: "not JSON", text: "{" },
    { name: "a byte-order mark before the JSON", text: `﻿${ok}` },
    { name: "an array envelope", text: `[${ok}]` },
    { name: "an extra envelope key", text: ok.replace('{"keyId"', '{"extra":1,"keyId"') },
    { name: "no payload", text: `{"keyId":"${main.keyId}","signature":"${sig}"}` },
    { name: "a malformed key id", text: ok.replace(main.keyId, "Flags_Test") },
    { name: "a key id of 33 characters", text: ok.replace(main.keyId, "k".repeat(33)) },
    { name: "an untrusted key id", text: await main.sign(payload(), "flags-unknown") },
    { name: "no trusted keys", text: ok, keys: {} },
    { name: "a padded signature", text: withSig(`${sig}==`) },
    { name: "a signature of 85 characters", text: withSig(sig.slice(0, 85)) },
    {
      name: "a signature with stray trailing bits",
      text: withSig(`${sig.slice(0, 85)}${stray(sig[85] ?? "A")}`),
    },
    { name: "a signature with a foreign character", text: withSig(`${sig.slice(0, 85)}+`) },
    { name: "a tampered payload byte", text: ok.replace('"sequence":5', '"sequence":6') },
    { name: "a tampered signature byte", text: withSig(flip(sig, 10)) },
    {
      name: "signed by another key under the trusted id",
      text: await other.sign(payload(), main.keyId),
    },
    {
      name: "the other key trusted under its own id",
      text: await other.sign(payload()),
      keys: { [other.keyId]: other.publicKey },
    },
    {
      name: "a float in the payload",
      text: await rawEnvelope(
        main,
        JSON.stringify(payload()).replace('"sequence":5', '"sequence":5.5'),
        payload(),
      ),
    },
    {
      name: "1.0 spells the integer it signs",
      text: await rawEnvelope(
        main,
        JSON.stringify(payload()).replace('"schema":1', '"schema":1.0'),
        payload(),
      ),
    },
    {
      name: "-0 spells the 0 it signs",
      text: await rawEnvelope(
        main,
        JSON.stringify(
          payload({ flags: { "swap.enabled": { enabled: true, rollout: 0 } } }),
        ).replace('"rollout":0', '"rollout":-0'),
        payload({ flags: { "swap.enabled": { enabled: true, rollout: 0 } } }),
      ),
    },
    {
      name: "a repeated key reads its last value",
      text: await rawEnvelope(
        main,
        JSON.stringify(payload()).replace('"sequence":5', '"sequence":9,"sequence":5'),
        payload(),
      ),
    },
    {
      name: "keys out of order and whitespace",
      text: await rawEnvelope(
        main,
        JSON.stringify(Object.fromEntries(Object.entries(payload()).reverse()), null, 2),
        payload(),
      ),
    },
    {
      name: "depth 16 reaches the signature check",
      text: await rawEnvelope(main, JSON.stringify(payload({ extra: nested(15) })), payload()),
    },
    {
      name: "depth 17 is refused before it",
      text: await rawEnvelope(main, JSON.stringify(payload({ extra: nested(16) })), payload()),
    },
    { name: "a payload that is null", text: await main.sign(null) },
    { name: "a payload that is an array", text: await main.sign([1]) },
    { name: "schema 2", ...(await signed({ schema: 2 })) },
    {
      name: "schema absent",
      text: await main.sign((({ schema: _s, ...rest }) => rest)(payload())),
    },
    { name: "schema as a string", ...(await signed({ schema: "1" })) },
    { name: "an unknown payload field", ...(await signed({ note: "x" })) },
    {
      name: "a payload field missing",
      text: await main.sign((({ sequence: _s, ...rest }) => rest)(payload())),
    },
    { name: "an unknown rule field", ...(await rule({ enabled: false, note: 1 })) },
    { name: "channel beta", ...(await signed({ channel: "beta" })) },
    { name: "channel development", ...(await signed({ channel: "development" })) },
    { name: "an unknown channel", ...(await signed({ channel: "nightly" })) },
    {
      name: "rollback is judged before the time window",
      text: ok,
      minSequence: 6,
      now: expiresAt + DAY,
    },
    { name: "issued exactly at the skew", text: ok, now: issuedAt - 300_000 },
    { name: "issued one millisecond past the skew", text: ok, now: issuedAt - 300_001 },
    { name: "one millisecond before expiry", text: ok, now: expiresAt - 1 },
    { name: "at expiry", text: ok, now: expiresAt },
    { name: "a rollback that has also expired", text: ok, now: expiresAt, minSequence: 6 },
    { name: "2026-02-30", ...(await signed({ issuedAt: "2026-02-30T00:00:00Z" })) },
    {
      name: "2028-02-29 is a date",
      ...(await signed({ issuedAt: "2028-02-29T00:00:00Z", expiresAt: "2028-03-01T00:00:00Z" })),
      now: Date.UTC(2028, 1, 29, 12),
    },
    {
      name: "2100-02-29 is not",
      ...(await signed({ issuedAt: "2100-02-28T00:00:00Z", expiresAt: "2100-02-29T00:00:00Z" })),
    },
    { name: "a year before 2000", ...(await signed({ issuedAt: "1999-12-31T23:59:59Z" })) },
    {
      name: "fractional seconds",
      ...(await signed({ issuedAt: stamp(NOW - DAY).replace("Z", ".000Z") })),
    },
    {
      name: "an offset instead of Z",
      ...(await signed({ issuedAt: stamp(NOW - DAY).replace("Z", "+00:00") })),
    },
    { name: "hour 24", ...(await signed({ issuedAt: "2026-11-15T24:00:00Z" })) },
    { name: "second 60", ...(await signed({ issuedAt: "2026-11-15T12:00:60Z" })) },
    { name: "a timestamp as a number", ...(await signed({ issuedAt: NOW - DAY })) },
    {
      name: "exactly 90 days",
      ...(await signed({ issuedAt: stamp(NOW - DAY), expiresAt: stamp(NOW - DAY + 90 * DAY) })),
    },
    {
      name: "90 days and a second",
      ...(await signed({
        issuedAt: stamp(NOW - DAY),
        expiresAt: stamp(NOW - DAY + 90 * DAY + 1000),
      })),
    },
    { name: "expiry equal to issue", ...(await signed({ expiresAt: stamp(NOW - DAY) })) },
    { name: "sequence 0", ...(await signed({ sequence: 0 })) },
    { name: "the largest safe sequence", ...(await signed({ sequence: Number.MAX_SAFE_INTEGER })) },
    {
      name: "a sequence past safe integers",
      text: await rawEnvelope(
        main,
        JSON.stringify(payload()).replace('"sequence":5', '"sequence":9007199254740992'),
        payload(),
      ),
    },
    { name: "64 flags", ...(await signed({ flags: flags64 })) },
    { name: "65 flags", ...(await signed({ flags: { ...flags64, "f.k64": { enabled: true } } })) },
    { name: "flags as an array", ...(await signed({ flags: [] })) },
    {
      name: "an unknown flag key is kept",
      ...(await signed({ flags: { "other.flag": { enabled: true } } })),
    },
    { name: "a key with one segment", ...(await signed({ flags: { swap: { enabled: false } } })) },
    {
      name: "a key with four dotted segments",
      ...(await signed({ flags: { "a.b.c.d": { enabled: false } } })),
    },
    {
      name: "a key with five segments",
      ...(await signed({ flags: { "a.b.c.d.e": { enabled: false } } })),
    },
    {
      name: "a key of 64 characters",
      ...(await signed({ flags: { [`a.${"b".repeat(62)}`]: { enabled: false } } })),
    },
    {
      name: "a key of 65 characters",
      ...(await signed({ flags: { [`a.${"b".repeat(63)}`]: { enabled: false } } })),
    },
    {
      name: "an uppercase key",
      ...(await signed({ flags: { "Swap.enabled": { enabled: false } } })),
    },
    {
      name: "a hyphen in the first segment",
      ...(await signed({ flags: { "sw-ap.enabled": { enabled: false } } })),
    },
    {
      name: "a hyphen in a later segment",
      ...(await signed({ flags: { "swap.en-abled": { enabled: false } } })),
    },
    { name: "a rule without enabled", ...(await rule({ rollout: 5 })) },
    { name: "enabled as a string", ...(await rule({ enabled: "false" })) },
    { name: "a rule that is not an object", ...(await rule(false)) },
    {
      name: "every targeting field",
      ...(await rule({
        chains: ["SN_SEPOLIA", "SN_MAIN"],
        enabled: true,
        maxVersion: "2.0.0",
        minVersion: "1.2.3",
        rollout: 2500,
      })),
    },
    { name: "empty chains", ...(await rule({ chains: [], enabled: true })) },
    {
      name: "a repeated chain",
      ...(await rule({ chains: ["SN_MAIN", "SN_MAIN"], enabled: true })),
    },
    { name: "an unknown chain", ...(await rule({ chains: ["SN_GOERLI"], enabled: true })) },
    {
      name: "three chains",
      ...(await rule({ chains: ["SN_MAIN", "SN_SEPOLIA", "SN_MAIN"], enabled: true })),
    },
    { name: "a two-part version", ...(await rule({ enabled: true, minVersion: "1.2" })) },
    {
      name: "a leading zero in a version",
      ...(await rule({ enabled: true, minVersion: "01.2.3" })),
    },
    {
      name: "a seven-digit version part",
      ...(await rule({ enabled: true, maxVersion: "1234567.0.0" })),
    },
    {
      name: "a six-digit version part",
      ...(await rule({ enabled: true, maxVersion: "123456.0.0" })),
    },
    {
      name: "minVersion above maxVersion",
      ...(await rule({ enabled: true, maxVersion: "1.9.9", minVersion: "1.10.0" })),
    },
    {
      name: "minVersion equal to maxVersion",
      ...(await rule({ enabled: true, maxVersion: "1.10.0", minVersion: "1.10.0" })),
    },
    { name: "rollout 10000", ...(await rule({ enabled: true, rollout: 10_000 })) },
    { name: "rollout 10001", ...(await rule({ enabled: true, rollout: 10_001 })) },
    { name: "rollout -1", ...(await rule({ enabled: true, rollout: -1 })) },
    {
      name: "a lone surrogate in an unknown field",
      text: await rawEnvelope(
        main,
        JSON.stringify(payload({ note: "x" })).replace('"x"', '"\\ud800"'),
        payload({ note: "\ud800" }),
      ),
    },
    {
      name: "a non-BMP character in an unknown field",
      text: await rawEnvelope(
        main,
        JSON.stringify(payload({ note: "😀" })),
        payload({ note: "😀" }),
      ),
    },
  ];
};

/** `verifyFlagDocument` for each case, on the production channel. */
export const verifyRows = async (main: Publisher, other: Publisher): Promise<unknown[]> => {
  const rows = [];
  for (const c of await cases(main, other)) {
    const keys = c.keys ?? { [main.keyId]: main.publicKey };
    const options = {
      channel: FEATURE_FLAG_CHANNEL,
      minSequence: c.minSequence ?? 0,
      now: c.now ?? NOW,
    };
    const out = verdict(
      await verifyFlagDocument(c.text, {
        ...options,
        trustedKeys: await importTrustedFlagKeys(keys),
      }),
    );
    rows.push({ block: "verify", name: c.name, keys, ...options, text: c.text, out });
  }
  return rows;
};
