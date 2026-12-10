/**
 * Gasless for a protected account (issue 1140). The paymaster quotes before
 * any signature exists, so its quote cannot cover the post-quantum check; a
 * protected account signs a raised fee cap instead: the independent ceiling,
 * held to the amount the user reviewed. Upgraded (OpenZeppelin class) and
 * created (post-quantum class) accounts both qualify; neither does without
 * the policy's "pq".
 */
import { describe, expect, test } from "bun:test";
import { GASLESS_RPC_ID } from "@bramble/transactions/gasless-rpc";
import {
  quoteGaslessOffers,
  submitReviewedGaslessInvoke,
} from "@bramble/transactions/gasless-submit";
import { OPENZEPPELIN_ACCOUNT_CLASS_HASH } from "@bramble/wallet-model/accounts";
import { pqAccountClassHash } from "@bramble/wallet-model/post-quantum";
import { type Call, OutsideExecutionVersion, outsideExecution, typedData } from "starknet";

const ACCOUNT = "0x5dccf9cfdcabb9e4ef45814bda1b056bb23063d0e9b64e5a845e9dfb3d23f10";
const FORWARDER = "0x127021a1b5a52d3174c2ab077c2b043c80369250d29428cee956d76ee51584f";
const USDC = "0x53c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8";
const RECIPIENT = "0x5ef2de1a7ccc0e9ef8d1a1e6e9c4c2b5d6a7f8e9d0c1b2a3f4e5d6c7b8a9f01";
const BEFORE = "0x6ae06b9d";
const NOW = Number(BigInt(BEFORE)) - 120;
const URL = "https://wallet.example/api/paymaster/mainnet";
const ROUTE = { chainId: "SN_MAIN", enabled: true, forwarder: FORWARDER, url: URL } as const;
/** Reference 1000 → independent ceiling 3500 (7/2). */
const REFERENCE = 1000n;
const PQ_CLASS = pqAccountClassHash("SN_SEPOLIA") ?? "0x1";

const userCall = (): Call => ({
  calldata: [RECIPIENT, "0x10", "0x0"],
  contractAddress: USDC,
  entrypoint: "transfer",
});

const typed = (fee: bigint) =>
  outsideExecution.getTypedData(
    "SN_MAIN",
    { caller: FORWARDER, execute_after: "0x1", execute_before: BEFORE },
    "0x5",
    [
      userCall(),
      {
        calldata: [FORWARDER, `0x${fee.toString(16)}`, "0x0"],
        contractAddress: USDC,
        entrypoint: "transfer",
      },
    ],
    OutsideExecutionVersion.V2,
  );

const quoteBody = () => ({
  fee: {
    estimated_fee_in_gas_token: "0x1",
    estimated_fee_in_strk: "0x1",
    gas_token_price_in_strk: "0x1",
    suggested_max_fee_in_gas_token: "0x3e8",
    suggested_max_fee_in_strk: "0x1",
  },
  parameters: { fee_mode: { gas_token: USDC, mode: "default" }, version: "0x1" },
  type: "invoke",
  typed_data: typed(1000n),
});

const json = (result: unknown): Response =>
  new Response(JSON.stringify({ id: GASLESS_RPC_ID, jsonrpc: "2.0", result }), { status: 200 });

type Posted = { method: string; params: unknown };

/** The value at `keys` in `value`, or undefined; `-1` is an array's last item. */
const at = (value: unknown, ...keys: (string | number)[]): unknown =>
  keys.reduce<unknown>(
    (current, key) =>
      Array.isArray(current) && typeof key === "number"
        ? current.at(key)
        : typeof current === "object" && current !== null && typeof key === "string"
          ? (current as Record<string, unknown>)[key]
          : undefined,
    value,
  );

const executedBody = (posted: readonly Posted[]): unknown =>
  at(
    posted.find((call) => call.method === "paymaster_executeTransaction")?.params,
    "transaction",
    "invoke",
    "typed_data",
  );

const paymaster = (posted: Posted[]) => async (_url: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as Posted;
  posted.push(body);
  if (body.method === "paymaster_isAvailable") return json(true);
  if (body.method === "paymaster_getSupportedTokens") {
    return json([{ decimals: 6, token_address: USDC }]);
  }
  if (body.method === "paymaster_executeTransaction") return json({ transaction_hash: "0x3" });
  return json(quoteBody());
};

const account = (classHash: string, postQuantum?: boolean) => ({
  accountContractType: "openzeppelin" as const,
  address: ACCOUNT,
  classHash,
  deployed: true,
  ...(postQuantum === undefined ? {} : { postQuantum }),
});

const submit = (classHash: string, postQuantum: boolean | undefined, reviewed: string) => {
  const posted: Posted[] = [];
  const signers = { full: 0, stark: 0 };
  const run = submitReviewedGaslessInvoke({
    account: account(classHash, postQuantum),
    calls: [userCall()],
    deployment: null,
    http: paymaster(posted),
    isAuthorized: () => true,
    nowSeconds: NOW,
    readNowSeconds: () => NOW,
    referenceFor: async () => REFERENCE,
    reviewed: { amount: reviewed, decimals: 6, label: "USDC", tokenAddress: USDC },
    route: ROUTE,
    signAccountHash: async () => {
      signers.full += 1;
      return ["0x1", "0x1", "0x2", "0x3"];
    },
    signHash: async () => {
      signers.stark += 1;
      return { publicKey: "0x3", r: "0x1", s: "0x2" };
    },
  });
  return { posted, run, signers };
};

const postedFee = (posted: readonly Posted[]): unknown =>
  at(executedBody(posted), "message", "Calls", -1, "Calldata", 1);

describe("gasless for a protected account", () => {
  test("an upgraded account signs the reviewed cap, not the paymaster's quote", async () => {
    const { posted, run, signers } = submit(OPENZEPPELIN_ACCOUNT_CLASS_HASH, true, "2000");
    await expect(run).resolves.toMatchObject({ userFee: { amount: "2000" } });
    expect(postedFee(posted)).toBe("0x7d0");
    expect(signers).toEqual({ full: 1, stark: 0 });
  });

  test("a created account qualifies by family; its cap stops at the ceiling", async () => {
    const { posted, run } = submit(PQ_CLASS, true, "9000");
    await expect(run).resolves.toMatchObject({ userFee: { amount: "3500" } });
    expect(postedFee(posted)).toBe("0xdac");
  });

  test("the signed hash is the raised body's, exactly as posted", async () => {
    let signedHash = "";
    const posted: Posted[] = [];
    await submitReviewedGaslessInvoke({
      account: account(OPENZEPPELIN_ACCOUNT_CLASS_HASH, true),
      calls: [userCall()],
      deployment: null,
      http: paymaster(posted),
      isAuthorized: () => true,
      nowSeconds: NOW,
      readNowSeconds: () => NOW,
      referenceFor: async () => REFERENCE,
      reviewed: { amount: "3000", decimals: 6, label: "USDC", tokenAddress: USDC },
      route: ROUTE,
      signAccountHash: async (messageHash) => {
        signedHash = messageHash;
        return ["0x1"];
      },
      signHash: async () => ({ publicKey: "0x3", r: "0x1", s: "0x2" }),
    });
    const body = executedBody(posted) as Parameters<typeof typedData.getMessageHash>[0];
    expect(signedHash).toBe(typedData.getMessageHash(body, ACCOUNT));
    expect(signedHash).toBe(typedData.getMessageHash(typed(3000n), ACCOUNT));
  });

  test("a post-quantum class without the policy's pq is refused before signing", async () => {
    const { posted, run, signers } = submit(PQ_CLASS, undefined, "2000");
    await expect(run).rejects.toMatchObject({ code: "v2_unsupported" });
    expect(posted).toEqual([]);
    expect(signers).toEqual({ full: 0, stark: 0 });
  });

  test("an ordinary account keeps the paymaster's amount", async () => {
    const { posted, run } = submit(OPENZEPPELIN_ACCOUNT_CLASS_HASH, undefined, "2000");
    await expect(run).resolves.toMatchObject({ userFee: { amount: "1000" } });
    expect(postedFee(posted)).toBe("0x3e8");
  });

  test("the offer a protected account reviews is its raised cap", async () => {
    const quoteFor = (postQuantum?: boolean) =>
      quoteGaslessOffers({
        account: account(OPENZEPPELIN_ACCOUNT_CLASS_HASH, postQuantum),
        calls: [userCall()],
        deployment: null,
        http: paymaster([]),
        nowSeconds: NOW,
        referenceFor: async () => REFERENCE,
        route: ROUTE,
        strkShort: true,
        tokens: [{ address: USDC, balance: "100000", decimals: 6, label: "USDC" }],
      });
    expect((await quoteFor(true)).map((offer) => offer.amount)).toEqual(["3500"]);
    expect((await quoteFor()).map((offer) => offer.amount)).toEqual(["1000"]);
  });

  test("a protected account that cannot hold the raised cap gets no offer", async () => {
    const offers = await quoteGaslessOffers({
      account: account(OPENZEPPELIN_ACCOUNT_CLASS_HASH, true),
      calls: [userCall()],
      deployment: null,
      http: paymaster([]),
      nowSeconds: NOW,
      referenceFor: async () => REFERENCE,
      route: ROUTE,
      strkShort: true,
      tokens: [{ address: USDC, balance: "2000", decimals: 6, label: "USDC" }],
    });
    expect(offers).toEqual([]);
  });
});
