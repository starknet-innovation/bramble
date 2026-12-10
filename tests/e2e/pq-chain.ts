/**
 * A small stateful Starknet node for the Quantum protection suites (issue
 * 1140), served to the built extension through Playwright routing (egress is
 * blackholed, so nothing here can reach a real network).
 *
 * It holds accounts (class, nonce, post-quantum signer) and answers the reads
 * the wallet makes: class, nonce, the account's `get_pq_*` views, balances,
 * fee estimates and transaction status. A submitted transaction takes effect
 * at once, the way a landed one would: an invoke carrying the account's own
 * `upgrade` and `initialize_pq` calls moves it to that class and signer, and a
 * DEPLOY_ACCOUNT creates the account its constructor describes. The reply
 * names the hash the node computes from the transaction itself, so the wallet
 * accepts it only if it signed exactly what it sent.
 *
 * Every submission is kept with its signature, which is what the suites
 * assert on: a protected account must send the long post-quantum signature,
 * never a bare Stark `[r, s]`. `diverge` makes one endpoint answer an
 * account differently from the others, to test restores that require two
 * Foundation endpoints to agree.
 */

import { parsePqAccountSignature } from "@bramble/wallet-model/post-quantum";
import type { BrowserContext, Route } from "@playwright/test";
import { constants, hash } from "starknet";

const MAINNET = constants.StarknetChainId.SN_MAIN;
const NOT_FOUND = { code: 20, message: "Contract not found" } as const;
// 100 tokens as a u256 [low, high] for an account the node holds: enough for
// any reviewed fee here. Every other address holds nothing, so a recovery
// search ends where the held accounts do.
const BALANCE = ["0x56bc75e2d63100000", "0x0"] as const;
const EMPTY = ["0x0", "0x0"] as const;

const selector = (name: string): bigint => BigInt(hash.getSelectorFromName(name));
const SELECTORS = {
  balance: [selector("balance_of"), selector("balanceOf")],
  initializePq: selector("initialize_pq"),
  mode: selector("get_pq_mode"),
  publicKey: selector("get_pq_public_key"),
  scheme: selector("get_pq_scheme"),
  upgrade: selector("upgrade"),
} as const;

const felt = (value: string | bigint | number): string => `0x${BigInt(value).toString(16)}`;
const key = (address: string): string => felt(address);

/** The post-quantum signer an account holds on chain. */
type ChainPqSigner = {
  readonly key: readonly string[];
  readonly mode: number;
  readonly scheme: number;
};

/** One account as the chain holds it. */
export type ChainAccount = {
  classHash: string;
  nonce: bigint;
  pq?: ChainPqSigner;
};

/** A transaction the wallet sent, with the hash the node computed for it. */
export type Submission = {
  readonly calldata: readonly string[];
  readonly hash: string;
  readonly sender: string;
  readonly signature: readonly string[];
  readonly type: "DEPLOY_ACCOUNT" | "INVOKE";
};

type RpcCall = {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: Record<string, unknown>;
};
type Tx = Record<string, unknown>;
type Bounds = Record<string, { max_amount: string; max_price_per_unit: string }>;

const da = (value: unknown): 0 | 1 => (value === "L2" ? 1 : 0);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((entry) => String(entry)) : [];

const boundsOf = (tx: Tx) => {
  const bounds = tx["resource_bounds"] as Bounds;
  const one = (name: string) => ({
    max_amount: BigInt(bounds[name]?.max_amount ?? "0x0"),
    max_price_per_unit: BigInt(bounds[name]?.max_price_per_unit ?? "0x0"),
  });
  return { l1_data_gas: one("l1_data_gas"), l1_gas: one("l1_gas"), l2_gas: one("l2_gas") };
};

const common = (tx: Tx) => ({
  chainId: MAINNET,
  feeDataAvailabilityMode: da(tx["fee_data_availability_mode"]),
  nonce: String(tx["nonce"] ?? "0x0"),
  nonceDataAvailabilityMode: da(tx["nonce_data_availability_mode"]),
  paymasterData: strings(tx["paymaster_data"]),
  resourceBounds: boundsOf(tx),
  tip: String(tx["tip"] ?? "0x0"),
  version: "0x3" as const,
});

const invokeHash = (tx: Tx): string =>
  hash.calculateInvokeTransactionHash({
    ...common(tx),
    accountDeploymentData: strings(tx["account_deployment_data"]),
    compiledCalldata: strings(tx["calldata"]),
    senderAddress: String(tx["sender_address"]),
  });

const deployHash = (tx: Tx, contractAddress: string): string =>
  hash.calculateDeployAccountTransactionHash({
    ...common(tx),
    classHash: String(tx["class_hash"]),
    compiledConstructorCalldata: strings(tx["constructor_calldata"]),
    contractAddress,
    salt: String(tx["contract_address_salt"]),
  });

// Cairo 1 multicall calldata: [count, (to, selector, length, ...data)*].
const multicall = (calldata: readonly string[]) => {
  const calls: { to: string; selector: bigint; data: string[] }[] = [];
  let at = 1;
  for (let index = 0; index < Number(BigInt(calldata[0] ?? "0x0")); index += 1) {
    const length = Number(BigInt(calldata[at + 2] ?? "0x0"));
    calls.push({
      data: calldata.slice(at + 3, at + 3 + length),
      selector: BigInt(calldata[at + 1] ?? "0x0"),
      to: key(calldata[at] ?? "0x0"),
    });
    at += 3 + length;
  }
  return calls;
};

const pqFrom = (data: readonly string[]): ChainPqSigner => {
  const length = Number(BigInt(data[2] ?? "0x0"));
  return {
    key: data.slice(3, 3 + length).map(felt),
    mode: Number(BigInt(data[1] ?? "0x0")),
    scheme: Number(BigInt(data[0] ?? "0x0")),
  };
};

/**
 * The post-quantum layout (scheme and mode) a submitted signature has, or null
 * for anything else, such as a bare Stark `[r, s]`. The node sees hex felts;
 * the layout check reads decimal ones.
 */
export const signatureLayout = (submission: Submission | undefined) =>
  parsePqAccountSignature((submission?.signature ?? []).map((value) => BigInt(value).toString()));

/** A fee estimate the wallet's review accepts: about 0.5 STRK at these prices. */
const FEE = {
  l1_data_gas_consumed: "0x200",
  l1_data_gas_price: "0x3b9aca00",
  l1_gas_consumed: "0x0",
  l1_gas_price: "0x3b9aca00",
  l2_gas_consumed: "0x2faf080",
  l2_gas_price: "0x2540be40",
  overall_fee: "0x6f05b59d3b20000",
  unit: "FRI",
} as const;

/** The node, its state and what it saw. */
export type PqChain = {
  /** The account at `address` as the chain holds it now, if any. */
  readonly account: (address: string) => ChainAccount | undefined;
  /** Makes `host` answer `address` as `view` (null: not deployed) from now on. */
  readonly diverge: (host: string, address: string, view: ChainAccount | null) => void;
  readonly route: (context: BrowserContext) => Promise<void>;
  readonly submissions: Submission[];
  /** Methods this node does not implement, as the wallet asked for them. */
  readonly unknown: string[];
};

/** A node on Mainnet holding `accounts` (keyed by address). */
export const createPqChain = (accounts: Readonly<Record<string, ChainAccount>> = {}): PqChain => {
  const state = new Map(
    Object.entries(accounts).map(([address, account]) => [key(address), account]),
  );
  const divergent = new Map<string, ChainAccount | null>();
  const submissions: Submission[] = [];
  const unknown: string[] = [];

  const view = (host: string, address: string): ChainAccount | undefined => {
    const id = `${host} ${key(address)}`;
    if (divergent.has(id)) return divergent.get(id) ?? undefined;
    return state.get(key(address));
  };

  const contractCall = (host: string, request: Record<string, unknown>): readonly string[] => {
    const entry = BigInt(String(request["entry_point_selector"] ?? "0x0"));
    if ((SELECTORS.balance as readonly bigint[]).includes(entry)) {
      const holder = strings(request["calldata"])[0];
      return holder !== undefined && view(host, holder) ? BALANCE : EMPTY;
    }
    const account = view(host, String(request["contract_address"] ?? "0x0"));
    const pq = account?.pq;
    if (entry === SELECTORS.scheme) return [felt(pq?.scheme ?? 0)];
    if (entry === SELECTORS.mode) return [felt(pq?.mode ?? 0)];
    if (entry === SELECTORS.publicKey) return [felt(pq?.key.length ?? 0), ...(pq?.key ?? [])];
    return EMPTY;
  };

  const invoke = (tx: Tx): string => {
    const sender = key(String(tx["sender_address"]));
    const transactionHash = invokeHash(tx);
    const calldata = strings(tx["calldata"]);
    submissions.push({
      calldata,
      hash: transactionHash,
      sender,
      signature: strings(tx["signature"]),
      type: "INVOKE",
    });
    const account = state.get(sender);
    if (account) {
      account.nonce += 1n;
      for (const call of multicall(calldata).filter((each) => each.to === sender)) {
        if (call.selector === SELECTORS.upgrade) account.classHash = felt(call.data[0] ?? "0x0");
        if (call.selector === SELECTORS.initializePq) account.pq = pqFrom(call.data);
      }
    }
    return transactionHash;
  };

  const deploy = (tx: Tx): { contract_address: string; transaction_hash: string } => {
    const constructorCalldata = strings(tx["constructor_calldata"]);
    const address = felt(
      hash.calculateContractAddressFromHash(
        String(tx["contract_address_salt"]),
        String(tx["class_hash"]),
        constructorCalldata,
        0,
      ),
    );
    const transactionHash = deployHash(tx, address);
    submissions.push({
      calldata: constructorCalldata,
      hash: transactionHash,
      sender: address,
      signature: strings(tx["signature"]),
      type: "DEPLOY_ACCOUNT",
    });
    // (stark_public_key, scheme, mode, pq_public_key)
    state.set(address, {
      classHash: felt(String(tx["class_hash"])),
      nonce: 1n,
      pq: pqFrom(constructorCalldata.slice(1)),
    });
    return { contract_address: address, transaction_hash: transactionHash };
  };

  const known = (transactionHash: unknown): boolean =>
    submissions.some((each) => BigInt(each.hash) === BigInt(String(transactionHash ?? "0x0")));

  const answer = (host: string, call: RpcCall) => {
    const id = call.id ?? null;
    const ok = (result: unknown) => ({ id, jsonrpc: "2.0", result });
    const fail = (error: { code: number; message: string }) => ({ error, id, jsonrpc: "2.0" });
    const params = call.params ?? {};
    const address = String(params["contract_address"] ?? "0x0");
    switch (call.method) {
      case "starknet_chainId":
        return ok(MAINNET);
      case "starknet_specVersion":
        return ok("0.10.0");
      case "starknet_blockHashAndNumber":
        return ok({ block_hash: "0xabc", block_number: 1 });
      case "starknet_getClassHashAt": {
        const account = view(host, address);
        return account ? ok(account.classHash) : fail(NOT_FOUND);
      }
      case "starknet_getNonce": {
        const account = view(host, address);
        return account ? ok(felt(account.nonce)) : fail(NOT_FOUND);
      }
      case "starknet_call":
        return ok(contractCall(host, (params["request"] ?? {}) as Record<string, unknown>));
      case "starknet_estimateFee":
        return ok(((params["request"] as unknown[] | undefined) ?? []).map(() => FEE));
      case "starknet_addInvokeTransaction":
        return ok({ transaction_hash: invoke(params["invoke_transaction"] as Tx) });
      case "starknet_addDeployAccountTransaction":
        return ok(deploy(params["deploy_account_transaction"] as Tx));
      case "starknet_getTransactionReceipt":
        return known(params["transaction_hash"])
          ? ok({
              actual_fee: { amount: "0x16345785d8a0000", unit: "FRI" },
              block_hash: "0xabc",
              block_number: 1,
              events: [],
              execution_resources: { l1_data_gas: 0, l1_gas: 0, l2_gas: 0 },
              execution_status: "SUCCEEDED",
              finality_status: "ACCEPTED_ON_L2",
              messages_sent: [],
              transaction_hash: felt(String(params["transaction_hash"])),
              type: "INVOKE",
            })
          : fail({ code: 29, message: "Transaction hash not found" });
      case "starknet_getTransactionStatus":
        return known(params["transaction_hash"])
          ? ok({ execution_status: "SUCCEEDED", finality_status: "ACCEPTED_ON_L2" })
          : fail({ code: 29, message: "Transaction hash not found" });
      default:
        unknown.push(`${host} ${String(call.method)}`);
        return fail({ code: -32601, message: "Method not found" });
    }
  };

  const route = async (context: BrowserContext): Promise<void> => {
    await context.route("https://*.starknet.org/**", async (served: Route) => {
      const host = new URL(served.request().url()).host;
      const body = served.request().postDataJSON() as RpcCall | RpcCall[];
      await served.fulfill({
        json: Array.isArray(body) ? body.map((call) => answer(host, call)) : answer(host, body),
      });
    });
  };

  return {
    account: (address) => state.get(key(address)),
    diverge: (host, address, account) => divergent.set(`${host} ${key(address)}`, account),
    route,
    submissions,
    unknown,
  };
};
