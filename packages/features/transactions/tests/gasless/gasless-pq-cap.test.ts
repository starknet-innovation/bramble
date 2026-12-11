/**
 * A protected account's gasless fee cap (issue 1140): only the forwarder
 * transfer amount is raised, only upward, never past the independent ceiling
 * or the reviewed amount, and the raised body passes the full check again.
 */
import { describe, expect, test } from "bun:test";
import {
  gaslessCapRaise,
  protectedGaslessCap,
  validateGaslessQuote,
  withGaslessFeeCap,
} from "@bramble/transactions/gasless-pq-cap";
import { type Call, OutsideExecutionVersion, outsideExecution, typedData } from "starknet";

const ACCOUNT = "0x5dccf9cfdcabb9e4ef45814bda1b056bb23063d0e9b64e5a845e9dfb3d23f10";
const FORWARDER = "0x127021a1b5a52d3174c2ab077c2b043c80369250d29428cee956d76ee51584f";
const USDC = "0x53c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8";
const RECIPIENT = "0x5ef2de1a7ccc0e9ef8d1a1e6e9c4c2b5d6a7f8e9d0c1b2a3f4e5d6c7b8a9f01";
const BEFORE = "0x6ae06b9d";
const NOW = Number(BigInt(BEFORE)) - 120;

const userCall = (): Call => ({
  calldata: [RECIPIENT, "0x10", "0x0"],
  contractAddress: USDC,
  entrypoint: "transfer",
});

const quote = (feeAmount: bigint, user: Call = userCall()) =>
  outsideExecution.getTypedData(
    "SN_MAIN",
    { caller: FORWARDER, execute_after: "0x1", execute_before: BEFORE },
    "0x5",
    [
      user,
      {
        calldata: [FORWARDER, `0x${feeAmount.toString(16)}`, "0x0"],
        contractAddress: USDC,
        entrypoint: "transfer",
      },
    ],
    OutsideExecutionVersion.V2,
  );

const check = (value: unknown, raiseTo?: bigint, ceiling = 10_000n) =>
  validateGaslessQuote({
    accountAddress: ACCOUNT,
    calls: [userCall()],
    ceiling,
    chainId: "SN_MAIN",
    forwarder: FORWARDER,
    gasToken: USDC,
    minimumRemainingSeconds: 10n,
    nowSeconds: NOW,
    quotedMax: 1000n,
    ...(raiseTo === undefined ? {} : { raiseTo }),
    value,
  });

describe("validateGaslessQuote", () => {
  test("without raiseTo it is the ordinary check, body unchanged", () => {
    const body = quote(1000n);
    const result = check(body);
    expect(result.ok && result.typedData === body && result.feeAmount === 1000n).toBe(true);
  });

  test("raises only the fee transfer, and signs the raised body's own hash", () => {
    const body = quote(1000n);
    const result = check(body, 4000n);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.feeAmount).toBe(4000n);
    expect(result.typedData).not.toBe(body);
    // Identical to what the paymaster would have built with a 4000 transfer.
    const expected = quote(4000n);
    expect(typedData.getMessageHash(result.typedData as never, ACCOUNT)).toBe(
      typedData.getMessageHash(expected, ACCOUNT),
    );
    // The paymaster's body is never mutated.
    expect(typedData.getMessageHash(body, ACCOUNT)).toBe(
      typedData.getMessageHash(quote(1000n), ACCOUNT),
    );
  });

  test("never lowers the paymaster's amount", () => {
    const result = check(quote(1000n), 500n);
    expect(result.ok && result.feeAmount === 1000n).toBe(true);
  });

  test("refuses a raise above the independent ceiling", () => {
    expect(check(quote(1000n), 20_000n)).toEqual({ ok: false, reason: "ceiling" });
  });

  test("raising does not excuse any other change from the paymaster", () => {
    const tampered = quote(1000n, { ...userCall(), calldata: [RECIPIENT, "0x11", "0x0"] });
    expect(check(tampered, 4000n).ok).toBe(false);
    const otherForwarder = structuredClone(quote(1000n)) as { message: { Caller: string } };
    otherForwarder.message.Caller = RECIPIENT;
    expect(check(otherForwarder, 4000n)).toEqual({ ok: false, reason: "forwarder" });
  });
});

describe("withGaslessFeeCap", () => {
  test("writes the amount as uint256 halves of the last call", () => {
    const raised = withGaslessFeeCap(quote(1n), (1n << 128n) + 5n) as {
      message: { Calls: { Calldata: string[] }[] };
    };
    expect(raised.message.Calls.at(-1)?.Calldata).toEqual([FORWARDER, "0x5", "0x1"]);
  });

  test("refuses anything not shaped as a fee transfer", () => {
    expect(withGaslessFeeCap(null, 5n)).toBeNull();
    expect(withGaslessFeeCap({ message: { Calls: [] } }, 5n)).toBeNull();
    expect(withGaslessFeeCap({ message: { Calls: [{ Calldata: ["0x1"] }] } }, 5n)).toBeNull();
    expect(withGaslessFeeCap(quote(1n), 0n)).toBeNull();
  });
});

describe("the cap a protected account signs", () => {
  test("is the ceiling, held to the reviewed amount", () => {
    expect(protectedGaslessCap(5000n)).toBe(5000n);
    expect(protectedGaslessCap(5000n, 3000n)).toBe(3000n);
    expect(protectedGaslessCap(5000n, 9000n)).toBe(5000n);
  });

  test("is raised only for a post-quantum account", () => {
    expect(gaslessCapRaise(undefined, 5000n)).toEqual({});
    expect(gaslessCapRaise(false, 5000n, "3000")).toEqual({});
    expect(gaslessCapRaise(true, 5000n, "3000")).toEqual({ raiseTo: 3000n });
  });
});
