/**
 * The `fee` block: `chargedGaslessFee` over direct receipt events, one case per branch it takes
 * (`charged` is decimal base units, or null when the events prove no charge); and the
 * `receiptEvents` block: what `getTransactionEvents` yields for a node's receipt reply, through
 * starknet.js (`readReceiptEvents` behind `readOwnReceipt`'s hash check).
 */
import { getTransactionEvents, type ReceiptEvent } from "@bramble/starknet/rpc";
import { chargedGaslessFee } from "@bramble/transactions/gasless-charged-fee";
import { UINT128_LIMIT } from "@bramble/wallet-model/networks";
import { cannedNode, type Reply } from "../mobile-parity-activity/fees";
import {
  ACCOUNT,
  CAP,
  CHARGED,
  decimal,
  FEE_RECIPIENT,
  FORWARDER,
  HASH,
  REAL_EVENTS,
  STRANGER,
  STRK,
  TRANSFER_EVENT_KEY,
  transfer,
  USDC,
} from "./shared";

type FeeInput = Parameters<typeof chargedGaslessFee>[0];

const LIMB = UINT128_LIMIT;
const REFUND = CAP - CHARGED;
const paid = transfer(ACCOUNT, FORWARDER, CAP);
const refund = transfer(FORWARDER, ACCOUNT, REFUND);

const FEE_CASES: readonly (readonly [string, readonly ReceiptEvent[], Partial<FeeInput>?])[] = [
  ["the mainnet shape: cap in, fee on, rest back", REAL_EVENTS],
  ["nothing comes back: the whole cap is charged", [paid]],
  ["a refund of one base unit", [paid, transfer(FORWARDER, ACCOUNT, 1n)]],
  ["a refund of all but one base unit", [paid, transfer(FORWARDER, ACCOUNT, CAP - 1n)]],
  ["a refund of the whole cap leaves nothing charged", [paid, transfer(FORWARDER, ACCOUNT, CAP)]],
  ["a refund larger than the cap", [paid, transfer(FORWARDER, ACCOUNT, CAP + 1n)]],
  ["two refunds add up", [paid, transfer(FORWARDER, ACCOUNT, 1n), refund]],
  [
    "the cap sent in two transfers adds up",
    [transfer(ACCOUNT, FORWARDER, CHARGED), transfer(ACCOUNT, FORWARDER, REFUND), refund],
  ],
  ["the account sent less than the cap", [transfer(ACCOUNT, FORWARDER, CAP - 1n), refund]],
  ["the account sent more than the cap", [...REAL_EVENTS, transfer(ACCOUNT, FORWARDER, 1n)]],
  ["no events", []],
  ["a zero cap", [transfer(ACCOUNT, FORWARDER, 0n)], { cap: 0n }],
  ["a negative cap", [transfer(ACCOUNT, FORWARDER, 0n)], { cap: -1n }],
  ["the cap paid to another party", [transfer(ACCOUNT, STRANGER, CAP), refund]],
  ["the cap paid by another party", [transfer(STRANGER, FORWARDER, CAP), refund]],
  ["the cap paid in another token", [transfer(ACCOUNT, FORWARDER, CAP, USDC), refund]],
  ["the cap emitted by another contract", [{ ...paid, fromAddress: STRANGER }, refund]],
  ["a refund in another token is ignored", [paid, transfer(FORWARDER, ACCOUNT, REFUND, USDC)]],
  ["a refund from another party is ignored", [paid, transfer(STRANGER, ACCOUNT, REFUND)]],
  ["a refund to another party is ignored", [paid, transfer(FORWARDER, STRANGER, REFUND)]],
  [
    "a refund under another event key is ignored",
    [paid, { ...refund, keys: ["0x1", FORWARDER, ACCOUNT] }],
  ],
  ["the cap under another event key", [{ ...paid, keys: ["0x1", ACCOUNT, FORWARDER] }, refund]],
  ["a gas token other than the fee's", REAL_EVENTS, { gasToken: USDC }],
  ["another forwarder", REAL_EVENTS, { forwarder: STRANGER }],
  ["another account", REAL_EVENTS, { account: STRANGER }],
  [
    "padded and decimal spellings of the same felts",
    [
      {
        data: [CAP.toString(), "0"],
        fromAddress: `0x000${STRK.slice(2)}`,
        keys: [
          TRANSFER_EVENT_KEY.toUpperCase().replace("0X", "0x"),
          `0x00${ACCOUNT.slice(2)}`,
          BigInt(FORWARDER).toString(),
        ],
      },
      refund,
    ],
  ],
  [
    "the legacy layout, parties in data",
    [
      {
        data: [ACCOUNT, FORWARDER, `0x${CAP.toString(16)}`, "0x0"],
        fromAddress: STRK,
        keys: [TRANSFER_EVENT_KEY],
      },
      {
        data: [FORWARDER, ACCOUNT, `0x${REFUND.toString(16)}`, "0x0"],
        fromAddress: STRK,
        keys: [TRANSFER_EVENT_KEY],
      },
    ],
  ],
  [
    "a cap with a high limb",
    [transfer(ACCOUNT, FORWARDER, LIMB + 5n), transfer(FORWARDER, ACCOUNT, LIMB)],
    { cap: LIMB + 5n },
  ],
  ["the cap with a stray high limb", [{ ...paid, data: [paid.data[0] ?? "", "0x1"] }, refund]],
  [
    "a low limb past 128 bits is malformed",
    [{ ...paid, data: [`0x${LIMB.toString(16)}`, "0x0"] }, refund],
    { cap: LIMB },
  ],
  ["a missing high limb is malformed", [{ ...paid, data: [paid.data[0] ?? ""] }, refund]],
  ["a non-hex amount is malformed", [{ ...paid, data: ["0xzz", "0x0"] }, refund]],
  ["a non-hex sender is malformed", [{ ...paid, keys: [TRANSFER_EVENT_KEY, "0xzz", FORWARDER] }]],
  ["a malformed refund is ignored", [paid, { ...refund, data: ["0xzz", "0x0"] }]],
];

const charged = (events: readonly ReceiptEvent[], input: Partial<FeeInput> = {}) => {
  const full: FeeInput = {
    account: ACCOUNT,
    cap: CAP,
    events,
    forwarder: FORWARDER,
    gasToken: STRK,
    ...input,
  };
  return {
    account: full.account,
    cap: full.cap.toString(),
    events: full.events,
    forwarder: full.forwarder,
    gasToken: full.gasToken,
    charged: decimal(chargedGaslessFee(full)),
  };
};

export const computeFees = () =>
  FEE_CASES.map(([name, events, input]) => ({ name, ...charged(events, input) }));

const event = (from: string, to: string, amount: bigint, token = STRK) => ({
  data: [`0x${amount.toString(16)}`, "0x0"],
  from_address: token,
  keys: [TRANSFER_EVENT_KEY, from, to],
});

const receipt = (fields: Record<string, unknown>): Reply => ({
  result: {
    actual_fee: { amount: "0x64", unit: "FRI" },
    block_hash: "0x1",
    block_number: 1,
    events: [event(ACCOUNT, FORWARDER, CAP), event(FORWARDER, FEE_RECIPIENT, CHARGED)],
    execution_resources: { l1_data_gas: 0, l1_gas: 0, l2_gas: 0 },
    execution_status: "SUCCEEDED",
    finality_status: "ACCEPTED_ON_L2",
    messages_sent: [],
    transaction_hash: HASH,
    type: "INVOKE",
    ...fields,
  },
});

const RECEIPT_CASES: readonly (readonly [string, Reply])[] = [
  ["a succeeded receipt", receipt({})],
  ["no events", receipt({ events: [] })],
  [
    "a padded emitter is canonicalized",
    receipt({ events: [event(ACCOUNT, FORWARDER, CAP, `0x00${STRK.slice(2)}`)] }),
  ],
  ["a reverted receipt", receipt({ execution_status: "REVERTED", revert_reason: "out of gas" })],
  ["events not a list", receipt({ events: {} })],
  [
    "one event without an emitter drops the list",
    receipt({ events: [event(ACCOUNT, FORWARDER, CAP), { data: [], keys: [] }] }),
  ],
  [
    "one event with a non-felt emitter drops the list",
    receipt({ events: [{ data: [], from_address: "0xzz", keys: [] }] }),
  ],
  [
    "one event with a non-string key drops the list",
    receipt({ events: [{ data: [], from_address: STRK, keys: [1] }] }),
  ],
  ["another transaction's receipt", receipt({ transaction_hash: STRANGER })],
  ["not found", { error: { code: 29, message: "Transaction hash not found" } }],
];

const URLS = ["https://parity.invalid/rpc"];

// A read that rejects records nothing, as `chargedGaslessFees` does.
const providerEvents = async (reply: Reply): Promise<unknown> => {
  const read = getTransactionEvents({ hashes: [HASH], rpcUrls: URLS }, cannedNode(reply));
  return (await read.catch(() => undefined))?.[HASH] ?? null;
};

export const computeReceiptEvents = async () => {
  const cases = [];
  for (const [name, reply] of RECEIPT_CASES) {
    cases.push({ events: await providerEvents(reply), hash: HASH, name, reply });
  }
  return cases;
};
