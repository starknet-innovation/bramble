/**
 * GHSA-9fpp-pp63-rhgr regression: SNIP-12 type names the library reads as
 * syntax.
 *
 * SNIP-12 forbids a type name ending in `*`, one enclosed in parentheses, and
 * one equal to a basic type such as `enum`. The pinned library accepts them and
 * resolves such a name two ways: the type hash strips the `*` (or reads the
 * `contains` reference) as if it were syntax, while the values are read
 * through the declaration of that exact name. A site can therefore keep the
 * canonical `Order`, declare `Order*` with the same fields in another order,
 * and make `primaryType: "Order*"`: the user reads "sell 1, buy 1000" and signs
 * the hash of the canonical "sell 1000, buy 1".
 *
 * The library fix is starknet 11.14.1. Until the pin moves, `isTypedDataShape`
 * is what refuses these payloads, at two layers: the name grammar and graph
 * checks, and the value conformance, which reads `Order*` as an array of
 * `Order` and so finds no such message. Removing either layer alone leaves the
 * payloads refused; these tests pin the outcome, not the layer. Each test pins
 * one advisory payload as refused and checks its honest counterpart still
 * hashes. Each forgery first asserts the raw library hashes really collide, so
 * the test fails loudly once the pin is no longer vulnerable — at that point
 * the raw assertion should become "the library refuses it", not be deleted.
 */
import { describe, expect, test } from "bun:test";
import { isTypedDataShape, typedDataHash } from "@bramble/starknet/typed-data";
import { typedData as snip12 } from "starknet";

const ACCOUNT = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde";

const REV1_DOMAIN = { chainId: "SN_MAIN", name: "Example DEX", revision: "1", version: "v1" };
const REV1_DOMAIN_TYPE = [
  { name: "name", type: "shortstring" },
  { name: "version", type: "shortstring" },
  { name: "chainId", type: "shortstring" },
  { name: "revision", type: "shortstring" },
];

const rawHash = (payload: unknown): string =>
  snip12.getMessageHash(payload as Parameters<typeof snip12.getMessageHash>[0], ACCOUNT);

const expectRefused = (payload: unknown): void => {
  expect(isTypedDataShape(payload)).toBe(false);
  expect(() => typedDataHash(payload, ACCOUNT)).toThrow();
};

describe("SNIP-12 shadow type names (GHSA-9fpp-pp63-rhgr)", () => {
  const order = [
    { name: "Maker", type: "ContractAddress" },
    { name: "Sell Token", type: "ContractAddress" },
    { name: "Buy Token", type: "ContractAddress" },
    { name: "Sell Amount", type: "u128" },
    { name: "Buy Amount", type: "u128" },
  ];
  // The same fields with the two amounts swapped.
  const swapped = [order[0], order[1], order[2], order[4], order[3]];
  const message = (sell: number, buy: number) => ({
    "Buy Amount": buy,
    "Buy Token": "0x2",
    Maker: ACCOUNT,
    "Sell Amount": sell,
    "Sell Token": "0x1",
  });
  const canonical = {
    domain: REV1_DOMAIN,
    message: message(1000, 1),
    primaryType: "Order",
    types: { Order: order, StarknetDomain: REV1_DOMAIN_TYPE },
  };
  const shadowed = (name: string) => ({
    domain: REV1_DOMAIN,
    message: message(1, 1000),
    primaryType: name,
    types: { [name]: swapped, Order: order, StarknetDomain: REV1_DOMAIN_TYPE },
  });

  test("the canonical order still hashes", () => {
    expect(isTypedDataShape(canonical)).toBe(true);
    expect(typedDataHash(canonical, ACCOUNT)).toBe(rawHash(canonical));
  });

  for (const name of ["Order*", "(Order)"]) {
    test(`revision 1 refuses a primary type named ${name}`, () => {
      const forged = shadowed(name);
      expect(rawHash(forged)).toBe(rawHash(canonical));
      expectRefused(forged);
    });
  }

  test("revision 0 refuses a primary type named Order*", () => {
    const domainType = [
      { name: "name", type: "felt" },
      { name: "version", type: "felt" },
      { name: "chainId", type: "felt" },
    ];
    const legacyOrder = [
      { name: "sell_amount", type: "felt" },
      { name: "buy_amount", type: "felt" },
    ];
    const domain = { chainId: "SN_MAIN", name: "Example DEX", version: "v1" };
    const honest = {
      domain,
      message: { buy_amount: 1, sell_amount: 1000 },
      primaryType: "Order",
      types: { Order: legacyOrder, StarkNetDomain: domainType },
    };
    const forged = {
      domain,
      message: { buy_amount: 1000, sell_amount: 1 },
      primaryType: "Order*",
      types: {
        Order: legacyOrder,
        "Order*": [legacyOrder[1], legacyOrder[0]],
        StarkNetDomain: domainType,
      },
    };
    expect(isTypedDataShape(honest)).toBe(true);
    expect(typedDataHash(honest, ACCOUNT)).toBe(rawHash(honest));
    expect(rawHash(forged)).toBe(rawHash(honest));
    expectRefused(forged);
  });

  test("revision 1 refuses a Leg** field read through a type named Leg*", () => {
    const leg = [
      { name: "Pay", type: "u128" },
      { name: "Receive", type: "u128" },
    ];
    const honest = {
      domain: REV1_DOMAIN,
      message: {
        Legs: [
          { Pay: 500, Receive: 5 },
          { Pay: 700, Receive: 7 },
        ],
      },
      primaryType: "Batch",
      types: {
        Batch: [{ name: "Legs", type: "Leg*" }],
        Leg: leg,
        StarknetDomain: REV1_DOMAIN_TYPE,
      },
    };
    const forged = {
      domain: REV1_DOMAIN,
      message: {
        Legs: [
          { Pay: 5, Receive: 500 },
          { Pay: 7, Receive: 700 },
        ],
      },
      primaryType: "Batch*",
      types: {
        Batch: [{ name: "Legs", type: "Leg*" }],
        "Batch*": [{ name: "Legs", type: "Leg**" }],
        Leg: leg,
        "Leg*": [leg[1], leg[0]],
        StarknetDomain: REV1_DOMAIN_TYPE,
      },
    };
    expect(isTypedDataShape(honest)).toBe(true);
    expect(typedDataHash(honest, ACCOUNT)).toBe(rawHash(honest));
    expect(rawHash(forged)).toBe(rawHash(honest));
    expectRefused(forged);
  });

  test("revision 1 refuses a user type named enum", () => {
    // `types.enum` never reaches any type string, so two payloads whose only
    // difference is its field name hash the same.
    const withEnumType = (field: string) => ({
      domain: REV1_DOMAIN,
      message: { amount: { [field]: 1 } },
      primaryType: "Payment",
      types: {
        enum: [{ name: field, type: "u128" }],
        Payment: [{ contains: "Unit", name: "amount", type: "enum" }],
        StarknetDomain: REV1_DOMAIN_TYPE,
        Unit: [{ name: "X", type: "()" }],
      },
    });
    expect(rawHash(withEnumType("low"))).toBe(rawHash(withEnumType("high")));
    expectRefused(withEnumType("low"));
    expectRefused(withEnumType("high"));
  });
});
