/**
 * Only the account refusing its signature in `__validate__` counts as a
 * validation refusal (issue 1140); the node's limit, fee, balance and nonce
 * answers that share code 55, indeterminate writes and transport failures
 * never do.
 */
import { describe, expect, test } from "bun:test";
import { hash, RpcError } from "starknet";
import { isAccountValidationRefusal } from "../../src/rpc/account-validation-refusal";
import { IndeterminateRpcWriteError, RpcTransportError } from "../../src/rpc/provider";

const nodeError = (code: number, data: unknown, message = "node error") =>
  new RpcError({ code, data, message } as never, "starknet_addInvokeTransaction", {});

describe("isAccountValidationRefusal", () => {
  test("a validation failure about the signature is a refusal", () => {
    expect(isAccountValidationRefusal(nodeError(55, "Execution failed: Out of gas"))).toBe(true);
    expect(isAccountValidationRefusal(nodeError(55, "Account: invalid signature"))).toBe(true);
  });

  test("an execution error is a refusal only inside __validate__", () => {
    const selector = hash.getSelectorFromName("__validate__");
    expect(isAccountValidationRefusal(nodeError(41, { execution_error: selector }))).toBe(true);
    expect(isAccountValidationRefusal(nodeError(41, "entry point __validate__ failed"))).toBe(true);
    expect(isAccountValidationRefusal(nodeError(41, { execution_error: "transfer failed" }))).toBe(
      false,
    );
  });

  test("the node's own limit, fee, balance and nonce answers are not refusals", () => {
    for (const data of [
      "Resource bounds were not satisfied: Max L2Gas price is lower than the actual gas price",
      "Insufficient account balance",
      "Invalid transaction nonce",
      "Fee below minimum",
    ]) {
      expect(isAccountValidationRefusal(nodeError(55, data))).toBe(false);
    }
    expect(isAccountValidationRefusal(nodeError(54, "Account balance is smaller"))).toBe(false);
  });

  test("a hex address, class hash or selector never reads as the node's own answer", () => {
    // "fee", "bad" and "dec" are hex words; only the prose says what failed.
    const data = {
      execution_error:
        "Account: invalid signature, address 0x0fee1bad, class hash 0xfeedface, selector 0x162da33a",
    };
    expect(isAccountValidationRefusal(nodeError(55, data))).toBe(true);
    expect(isAccountValidationRefusal(nodeError(55, "Fee below minimum, address 0xabc"))).toBe(
      false,
    );
  });

  test("indeterminate writes, transport failures and plain errors are not refusals", () => {
    expect(isAccountValidationRefusal(new IndeterminateRpcWriteError("unknown"))).toBe(false);
    expect(isAccountValidationRefusal(new RpcTransportError("timeout"))).toBe(false);
    expect(isAccountValidationRefusal(new Error("Account validation failed"))).toBe(false);
    expect(isAccountValidationRefusal("Account validation failed")).toBe(false);
  });
});
