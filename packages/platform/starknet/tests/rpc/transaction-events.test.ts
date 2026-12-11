/**
 * Receipt event reads for gasless fee reconciliation (issue 1140): only a
 * succeeded receipt's well-formed events list is returned, read through
 * starknet.js's real receipt object, and a hash without one is left out.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { getTransactionEvents, readReceiptEvents } from "@bramble/starknet/rpc";
import { createTransactionReceipt, logger, type RpcProvider } from "starknet";

const previousLogLevel = logger.getLogLevel();
beforeAll(() => logger.setLogLevel("FATAL"));
afterAll(() => logger.setLogLevel(previousLogLevel));

const EVENT = { data: ["0x5", "0x0"], from_address: "0x04718f", keys: ["0x99", "0x1", "0x2"] };

const libraryReceipt = (fields: Record<string, unknown>) =>
  createTransactionReceipt({
    actual_fee: { amount: "0x1", unit: "FRI" },
    execution_status: "SUCCEEDED",
    finality_status: "ACCEPTED_ON_L2",
    transaction_hash: "0x1",
    type: "INVOKE",
    ...fields,
  } as Parameters<typeof createTransactionReceipt>[0]);

describe("readReceiptEvents", () => {
  test("reads a succeeded receipt's events with a canonical emitter", () => {
    expect(readReceiptEvents(libraryReceipt({ events: [EVENT] }))).toEqual([
      { data: ["0x5", "0x0"], fromAddress: "0x4718f", keys: ["0x99", "0x1", "0x2"] },
    ]);
  });

  test("returns nothing for a reverted receipt or a malformed events list", () => {
    expect(readReceiptEvents({ events: [EVENT], execution_status: "REVERTED" })).toBeUndefined();
    expect(readReceiptEvents({ events: "x", execution_status: "SUCCEEDED" })).toBeUndefined();
    expect(
      readReceiptEvents({
        events: [EVENT, { ...EVENT, keys: [1] }],
        execution_status: "SUCCEEDED",
      }),
    ).toBeUndefined();
    expect(
      readReceiptEvents({
        events: [{ ...EVENT, from_address: "not a felt" }],
        execution_status: "SUCCEEDED",
      }),
    ).toBeUndefined();
  });
});

describe("getTransactionEvents", () => {
  test("returns events per hash and leaves out hashes without a usable receipt", async () => {
    const events = await getTransactionEvents(
      { hashes: ["0x1", "0x2", "0x3"], rpcUrls: ["https://rpc.example"] },
      () =>
        ({
          async getTransactionReceipt(hash: string) {
            if (hash === "0x2") {
              throw Object.assign(new Error("rpc error"), {
                baseError: { code: 29, message: "rpc error" },
              });
            }
            return hash === "0x1"
              ? libraryReceipt({ events: [EVENT] })
              : libraryReceipt({
                  events: [EVENT],
                  execution_status: "REVERTED",
                  revert_reason: "x",
                });
          },
        }) as unknown as RpcProvider,
    );
    expect(Object.keys(events)).toEqual(["0x1"]);
  });

  test("leaves out a receipt that belongs to another transaction", async () => {
    const events = await getTransactionEvents(
      { hashes: ["0x1", "0x2"], rpcUrls: ["https://rpc.example"] },
      () =>
        ({
          async getTransactionReceipt() {
            return libraryReceipt({ events: [EVENT], transaction_hash: "0x01" });
          },
        }) as unknown as RpcProvider,
    );
    expect(Object.keys(events)).toEqual(["0x1"]);
  });
});
