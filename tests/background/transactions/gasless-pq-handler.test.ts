/**
 * Gasless send from a protected account through the real transfer handlers
 * (issue 1140). The paymaster quotes before the post-quantum signature
 * exists, so the account's "Pay up to" is the raised cap (the 7/2 ceiling of
 * the wallet's own estimate), the execute body carries that cap, and the full
 * signer signs it. A turn-on still settling is refused before any quote.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { isRecord } from "@bramble/core/json";
import { gaslessFeeCeiling } from "@bramble/transactions/gasless-ceiling";
import { typedData } from "starknet";
import { PQ_UNCONFIRMED } from "../../../apps/extension/src/background/accounts/pq-guard";
import {
  registerDom,
  unregisterDom,
} from "../../../packages/presentation/wallet-ui/tests/support/groups-harness";
import {
  account,
  byMethod,
  extensionSender,
  REFERENCE,
  TX_HASH,
  USDC,
} from "./gasless-handler-constants";
import {
  closeGaslessHarness,
  openGaslessHarness,
  reviewMessage,
  transferMessage,
} from "./gasless-handler-fixture";
import { sendPayChoice } from "./gasless-handler-ui";

beforeAll(() => registerDom());

afterAll(async () => {
  closeGaslessHarness();
  await unregisterDom();
});

afterEach(closeGaslessHarness);

const CAP = gaslessFeeCeiling(REFERENCE);

const review = async (harness: ReturnType<typeof openGaslessHarness>) => {
  const response = await harness.handler(reviewMessage, extensionSender);
  if (!isRecord(response) || !isRecord(response["review"])) {
    throw new Error(JSON.stringify(response));
  }
  return response["review"] as Parameters<typeof sendPayChoice>[0] & {
    readonly gaslessFees?: readonly unknown[];
  };
};

describe("gasless send from a protected account", () => {
  test("offers the raised cap, posts it, and signs it with the full signer", async () => {
    const harness = openGaslessHarness("signer");
    const offer = sendPayChoice(await review(harness));
    expect(offer).toEqual({
      amount: CAP.toString(),
      decimals: 6,
      label: "USDC",
      tokenAddress: USDC,
    });

    const response = await harness.handler(transferMessage({ gaslessFee: offer }), extensionSender);
    expect(response).toEqual({ ok: true, transactionHash: TX_HASH });

    const [execute] = byMethod(harness.posts, "paymaster_executeTransaction");
    const invoke =
      isRecord(execute?.params) && isRecord(execute.params["transaction"])
        ? execute.params["transaction"]["invoke"]
        : null;
    if (!isRecord(invoke) || !isRecord(invoke["typed_data"])) throw new Error("no execute body");
    const body = invoke["typed_data"] as unknown as Parameters<typeof typedData.getMessageHash>[0];
    const calls = isRecord(body.message) ? body.message["Calls"] : null;
    const fee = Array.isArray(calls) ? calls.at(-1) : null;
    expect(isRecord(fee) && Array.isArray(fee["Calldata"]) && BigInt(fee["Calldata"][1])).toBe(CAP);
    expect(invoke["signature"]).toEqual(["0x1", "0x1", "0x1", "0x2"]);
    // Only the full signer signed, over the raised body's own hash.
    expect(harness.signed).toEqual([`pq:${typedData.getMessageHash(body, account.address)}`]);
    const [row] = await harness.activity.list();
    expect(row?.userFee).toEqual({ amount: CAP.toString(), token: "USDC", tokenAddress: USDC });
  });

  test("a turn-on still settling is refused before any fee or paymaster request", async () => {
    const harness = openGaslessHarness("pending");
    const response = await harness.handler(reviewMessage, extensionSender);
    // The signing policy refuses the review itself; no gasless choice exists.
    expect(response).toEqual({ error: PQ_UNCONFIRMED });
    expect(harness.posts).toEqual([]);
    expect(harness.signed).toEqual([]);
  });

  test("an ordinary account still pays the paymaster's quote", async () => {
    const harness = openGaslessHarness();
    const offer = sendPayChoice(await review(harness));
    expect(offer.amount).toBe(REFERENCE.toString());
  });
});
