/**
 * Post-quantum account shapes (issue 1140).
 *
 * The account contract (contracts/pq-account) refuses any key, constructor or
 * signature whose layout differs from these by one felt, so each layout is
 * pinned here against the contract's README and interface, and every
 * malformed input is refused before it could be signed or broadcast.
 */
import { describe, expect, test } from "bun:test";
import {
  composePqAccountSignature,
  isPqPublicKey,
  isPqSignerRef,
  PQ_ACCOUNT_CLASS_HASHES,
  PQ_MODE_HYBRID,
  PQ_MODE_PQ_ONLY,
  PQ_SCHEME_FALCON,
  PQ_SCHEME_SLH_DSA,
  parsePqAccountSignature,
  pqAccountClassHash,
  pqAccountSignatureLength,
  pqConstructorCalldata,
  samePqPublicKey,
} from "@bramble/wallet-model/post-quantum";

const felts = (count: number, start = 1): string[] =>
  Array.from({ length: count }, (_, index) => `0x${(index + start).toString(16)}`);

const SLH_KEY = felts(2, 0x100);
const FALCON_KEY = felts(29, 0x200);
const SLH_SIG = felts(491);
const FALCON_SIG = felts(60);
const STARK = { r: "0xaa", s: "0xbb" };

describe("class per network", () => {
  test("mainnet and Sepolia wallet flows use the declared hybrid class", () => {
    expect(pqAccountClassHash("SN_SEPOLIA")).toBe(
      "0xa60c75061c9650d7f15e11e1bb687917da5bddf23a36eeddee24b2611d6754",
    );
    expect(PQ_ACCOUNT_CLASS_HASHES.SN_MAIN).toBe(pqAccountClassHash("SN_SEPOLIA"));
    expect(pqAccountClassHash("SN_MAIN")).toBe(PQ_ACCOUNT_CLASS_HASHES.SN_SEPOLIA);
    expect(pqAccountClassHash("SN_DEVNET")).toBeNull();
  });
});

describe("constructor calldata", () => {
  test("hybrid carries the Stark key, then scheme, mode and the length-prefixed key", () => {
    expect(pqConstructorCalldata("0x0abc", PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, SLH_KEY)).toEqual([
      "0xabc",
      "0x1",
      "0x1",
      "0x2",
      ...SLH_KEY,
    ]);
  });

  test("post-quantum only stores no Stark key", () => {
    expect(pqConstructorCalldata("0xabc", PQ_SCHEME_FALCON, PQ_MODE_PQ_ONLY, FALCON_KEY)).toEqual([
      "0x0",
      "0x2",
      "0x2",
      "0x1d",
      ...FALCON_KEY,
    ]);
  });

  test("a key of another scheme's length is refused", () => {
    expect(() =>
      pqConstructorCalldata("0xabc", PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, FALCON_KEY),
    ).toThrow();
    expect(() =>
      pqConstructorCalldata("0xabc", PQ_SCHEME_FALCON, PQ_MODE_HYBRID, SLH_KEY),
    ).toThrow();
  });

  test("hybrid without a Stark key is refused", () => {
    expect(() =>
      pqConstructorCalldata("0x0", PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, SLH_KEY),
    ).toThrow();
  });
});

describe("account signature", () => {
  test("hybrid: [1, scheme, r, s, ...pq]", () => {
    const signature = composePqAccountSignature(PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, STARK, SLH_SIG);
    expect(signature.slice(0, 4)).toEqual(["1", "1", "0xaa", "0xbb"]);
    expect(signature).toHaveLength(495);
    expect(signature).toHaveLength(pqAccountSignatureLength(PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID));
  });

  test("post-quantum only: [1, scheme, ...pq]", () => {
    const signature = composePqAccountSignature(
      PQ_SCHEME_FALCON,
      PQ_MODE_PQ_ONLY,
      null,
      FALCON_SIG,
    );
    expect(signature.slice(0, 2)).toEqual(["1", "2"]);
    expect(signature).toHaveLength(62);
  });

  test("a Stark half is required exactly in hybrid mode", () => {
    expect(() =>
      composePqAccountSignature(PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, null, SLH_SIG),
    ).toThrow();
    expect(() =>
      composePqAccountSignature(PQ_SCHEME_SLH_DSA, PQ_MODE_PQ_ONLY, STARK, SLH_SIG),
    ).toThrow();
  });

  test("a truncated or foreign-scheme signature is refused", () => {
    expect(() =>
      composePqAccountSignature(PQ_SCHEME_SLH_DSA, PQ_MODE_HYBRID, STARK, SLH_SIG.slice(1)),
    ).toThrow();
    expect(() =>
      composePqAccountSignature(PQ_SCHEME_FALCON, PQ_MODE_HYBRID, STARK, SLH_SIG),
    ).toThrow();
  });

  test("parse reads back the four layouts and nothing else", () => {
    for (const [scheme, sig] of [
      [PQ_SCHEME_SLH_DSA, SLH_SIG],
      [PQ_SCHEME_FALCON, FALCON_SIG],
    ] as const) {
      expect(
        parsePqAccountSignature(composePqAccountSignature(scheme, PQ_MODE_HYBRID, STARK, sig)),
      ).toEqual({ mode: PQ_MODE_HYBRID, scheme });
      expect(
        parsePqAccountSignature(composePqAccountSignature(scheme, PQ_MODE_PQ_ONLY, null, sig)),
      ).toEqual({ mode: PQ_MODE_PQ_ONLY, scheme });
    }
    expect(parsePqAccountSignature(["1", "1", ...SLH_SIG.slice(1)])).toBeNull();
    expect(parsePqAccountSignature(["2", "1", ...SLH_SIG])).toBeNull();
    expect(parsePqAccountSignature(["1", "3", ...SLH_SIG])).toBeNull();
    expect(parsePqAccountSignature(["0xaa", "0xbb"])).toBeNull();
  });
});

describe("stored signer record", () => {
  test("accepts exactly the recorded shape", () => {
    const ref = {
      mode: PQ_MODE_HYBRID,
      origin: "upgraded",
      publicKey: SLH_KEY,
      scheme: PQ_SCHEME_SLH_DSA,
    };
    expect(isPqSignerRef(ref)).toBe(true);
    expect(isPqSignerRef({ ...ref, extra: 1 })).toBe(false);
    expect(isPqSignerRef({ ...ref, origin: "imported" })).toBe(false);
    expect(isPqSignerRef({ ...ref, publicKey: FALCON_KEY })).toBe(false);
    expect(isPqSignerRef({ ...ref, mode: 3 })).toBe(false);
  });

  test("public keys must be canonical felts", () => {
    expect(isPqPublicKey(PQ_SCHEME_SLH_DSA, ["0x01", "0x2"])).toBe(false);
    expect(isPqPublicKey(PQ_SCHEME_SLH_DSA, ["0x1", "0x2"])).toBe(true);
  });

  test("samePqPublicKey compares felts numerically and needs equal length", () => {
    expect(samePqPublicKey(["0x01", "0xAB"], ["0x1", "0xab"])).toBe(true);
    expect(samePqPublicKey(["0x1"], ["0x1", "0x2"])).toBe(false);
    expect(samePqPublicKey(["0x1", "0x2"], ["0x1", "0x3"])).toBe(false);
  });
});
