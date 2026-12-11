/**
 * The journal step of an explicit deployment: `submitAccountDeployment`
 * reports the last hash its signer signed (for Braavos, the transaction hash
 * after the auxiliary one), at nonce 0, before the deployment is sent; a
 * journal that cannot record it sends nothing; and a reply naming another
 * hash stays indeterminate after the signed one was reported.
 */
import { describe, expect, test } from "bun:test";
import { submitAccountDeployment } from "@bramble/starknet/deployment";
import { INVOKE_NOT_JOURNALED, IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import type { DerivedAccountRef } from "@bramble/wallet-model/accounts";
import { type Account, CallData, hash, logger, type RpcProvider } from "starknet";

logger.setLogLevel("FATAL");

const PUBLIC_KEY = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const CLASS_HASH = "0x2b31e19e45c06f29234e06e2ee98a9966479ba3067f8785ed972794fdb0065c";
const DEPLOY_ADDRESS = hash.calculateContractAddressFromHash(
  "0x0",
  CLASS_HASH,
  CallData.compile([PUBLIC_KEY]),
  0,
);
const account: DerivedAccountRef = {
  accountContractType: "openzeppelin",
  address: DEPLOY_ADDRESS,
  classHash: CLASS_HASH,
  derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" },
  id: `SN_MAIN:${DEPLOY_ADDRESS}`,
  networkId: "SN_MAIN",
  publicKeyX: PUBLIC_KEY,
  publicKeyY: "0x5234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
};
const REVIEWED_DEPLOYMENT = { overallFee: "1000", unit: "FRI" } as const;

// An undeployed account on mainnet: the class read answers contract not found.
const makeProvider = (): RpcProvider =>
  ({
    async getChainId() {
      return "0x534e5f4d41494e";
    },
    async getClassHashAt() {
      throw Object.assign(new Error("Contract not found"), { baseError: { code: 20 } });
    },
  }) as unknown as RpcProvider;

describe("deployment journal", () => {
  // An account whose deploy signs `hashes` in order, then sends through the
  // provider it was built on, as starknet.js does.
  const sendingAccount =
    (hashes: readonly string[]) =>
    (sendVia: RpcProvider, _stored: unknown, guardedSignHash: (hash: string) => Promise<unknown>) =>
      ({
        async deployAccount() {
          for (const signed of hashes) await guardedSignHash(signed);
          return (
            sendVia as unknown as { deployAccountContract: () => Promise<unknown> }
          ).deployAccountContract();
        },
        estimateAccountDeployFee: async () => ({
          overall_fee: 1n,
          resourceBounds: { l1_gas: { max_amount: 1n, max_price_per_unit: 1n } },
          unit: "FRI",
        }),
      }) as unknown as Account;
  const sendingNode = (events: string[], reply: unknown) => () =>
    ({
      ...makeProvider(),
      async deployAccountContract() {
        events.push("sent");
        return reply;
      },
    }) as unknown as RpcProvider;

  test("journals the last signed hash, at nonce 0, before the deployment is sent", async () => {
    const events: string[] = [];
    const submitted = await submitAccountDeployment(
      {
        account,
        onSigned: async (signed) => {
          events.push(`journal ${signed.transactionHash} ${signed.nonce} ${signed.senderAddress}`);
        },
        reviewedFee: REVIEWED_DEPLOYMENT,
        rpcUrls: ["https://rpc.example"],
        signHash: async () => ({ publicKey: PUBLIC_KEY, r: "0x1", s: "0x2" }),
      },
      sendingNode(events, { transaction_hash: "0x123" }),
      // Braavos signs an auxiliary hash before the transaction's own.
      sendingAccount(["0xa", "0x123"]),
    );
    expect(submitted.transactionHash).toBe("0x123");
    expect(events).toEqual([`journal 0x123 0x0 ${DEPLOY_ADDRESS}`, "sent"]);
  });

  test("a journal that cannot record it sends nothing", async () => {
    const events: string[] = [];
    await expect(
      submitAccountDeployment(
        {
          account,
          onSigned: async () => {
            throw new Error("storage full");
          },
          reviewedFee: REVIEWED_DEPLOYMENT,
          rpcUrls: ["https://rpc.example"],
          signHash: async () => ({ publicKey: PUBLIC_KEY, r: "0x1", s: "0x2" }),
        },
        sendingNode(events, { transaction_hash: "0x123" }),
        sendingAccount(["0x123"]),
      ),
    ).rejects.toThrow(INVOKE_NOT_JOURNALED);
    expect(events).toEqual([]);
  });

  test("a reply naming another hash is indeterminate after the signed one was journaled", async () => {
    const journaled: string[] = [];
    await expect(
      submitAccountDeployment(
        {
          account,
          onSigned: async (signed) => {
            journaled.push(signed.transactionHash);
          },
          reviewedFee: REVIEWED_DEPLOYMENT,
          rpcUrls: ["https://rpc.example"],
          signHash: async () => ({ publicKey: PUBLIC_KEY, r: "0x1", s: "0x2" }),
        },
        sendingNode([], { transaction_hash: "0x456" }),
        sendingAccount(["0x123"]),
      ),
    ).rejects.toBeInstanceOf(IndeterminateRpcWriteError);
    expect(journaled).toEqual(["0x123"]);
  });
});
