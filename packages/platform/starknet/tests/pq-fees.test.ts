/**
 * Post-quantum fees (issue 1140): a protected account's estimate carries its
 * validation gas, a new protected account's deploy also gets the Falcon L1
 * data floor, and a deployment refuses before signing without a review.
 */
import { describe, expect, test } from "bun:test";
import { pqAccountDeployment, withPqDeployBounds } from "@bramble/starknet/post-quantum-account";
import { submitPqDeployment } from "@bramble/starknet/pq-deployment";
import { INVOKE_NOT_JOURNALED, IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import { type Account, RpcProvider } from "starknet";
import { estimateExactInvokeFee } from "../src/rpc/invoke-fee";

const bounds = {
  l1_data_gas: { max_amount: 128n, max_price_per_unit: 7n },
  l1_gas: { max_amount: 0n, max_price_per_unit: 5n },
  l2_gas: { max_amount: "0x1e8480", max_price_per_unit: 3n },
};
const CLASS = "0x11c4e33b11eae2f9d15a04b580ce9b925f37ce863990508e079a1dedbc35908";
const CURRENT_CLASS = "0xa60c75061c9650d7f15e11e1bb687917da5bddf23a36eeddee24b2611d6754";
const SLH_KEY = ["0x101", "0x102"];

describe("post-quantum fee bounds", () => {
  test("deploy bounds add validation gas and the Falcon L1 data floor", () => {
    const falcon = withPqDeployBounds(bounds, 2, CURRENT_CLASS);
    expect(falcon.l2_gas.max_amount).toBe(2_000_000n + 34_000_000n);
    expect(withPqDeployBounds(bounds, 2, CLASS).l2_gas.max_amount).toBe(2_000_000n + 54_000_000n);
    expect(falcon.l1_data_gas).toEqual({ max_amount: 4_000n, max_price_per_unit: 7n });
    const slh = withPqDeployBounds(
      { ...bounds, l1_data_gas: { max_amount: 5_000n, max_price_per_unit: 7n } },
      1,
      CURRENT_CLASS,
    );
    expect(slh.l1_data_gas.max_amount).toBe(5_000n);
  });

  test("an invoke estimate for a protected account carries the validation gas", async () => {
    const account = {
      estimateInvokeFee: async () => ({ overall_fee: 1n, resourceBounds: bounds, unit: "FRI" }),
    } as unknown as Account;
    const ref = { address: "0x1", networkId: "SN_SEPOLIA" } as never;
    const plain = await estimateExactInvokeFee(account, ref, [], undefined, true, true);
    const pq = await estimateExactInvokeFee(account, ref, [], undefined, true, true, 1);
    expect(plain.resourceBounds as unknown).toBe(bounds);
    expect(pq.resourceBounds.l2_gas.max_amount).toBe(34_000_000n);
  });
});

describe("protected account deployment", () => {
  const deployment = pqAccountDeployment("0xabc", 1, 1, SLH_KEY, CLASS);
  const input = {
    account: {
      address: deployment.contractAddress,
      networkId: "SN_SEPOLIA" as const,
      publicKeyX: "0xabc",
    },
    mode: 1 as const,
    pqClassHash: CLASS,
    pqPublicKey: SLH_KEY,
    scheme: 1 as const,
    signAccountHash: async () => {
      throw new Error("must not sign");
    },
  };
  const provider = () =>
    ({ getChainId: async () => "0x534e5f5345504f4c4941" }) as unknown as RpcProvider;

  test("refuses without a reviewed fee, before signing", async () => {
    await expect(
      submitPqDeployment({ ...input, reviewedFee: undefined }, ["http://node"], provider),
    ).rejects.toThrow("deployment fee was not reviewed");
  });

  test("refuses an address its keys do not derive", async () => {
    await expect(
      submitPqDeployment(
        {
          ...input,
          account: { ...input.account, address: "0x999" },
          reviewedFee: { overallFee: "1", unit: "FRI" },
        },
        ["http://node"],
        () =>
          ({
            estimateAccountDeployFee: async () => ({ resourceBounds: bounds }),
            getChainId: async () => "0x534e5f5345504f4c4941",
          }) as unknown as RpcProvider,
      ),
    ).rejects.toThrow();
  });

  // A node that estimates and accepts the deploy, replying `reply(signed)`.
  const acceptingNode = (seen: { signed?: string }, reply: (signed?: string) => unknown) => {
    const implementations = {
      async deployAccount() {
        return {
          contract_address: deployment.contractAddress,
          transaction_hash: reply(seen.signed),
        };
      },
      async getEstimateFee() {
        return [
          {
            l1_data_gas_consumed: "0xa",
            l1_data_gas_price: "0x2",
            l1_gas_consumed: "0x0",
            l1_gas_price: "0x2",
            l2_gas_consumed: "0x3e8",
            l2_gas_price: "0x1",
            overall_fee: "0x3fc",
            unit: "FRI",
          },
        ];
      },
    };
    const responses: Readonly<Record<string, unknown>> = {
      getChainId: "0x534e5f5345504f4c4941",
      getNonceForAddress: "0x0",
      specVersion: "0.8.1",
    };
    const channel = new Proxy(implementations, {
      get(target, property, receiver) {
        if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
        if (typeof property === "symbol") return undefined;
        return async () => responses[String(property)];
      },
    });
    return () =>
      ({
        channel,
        getChainId: async () => "0x534e5f5345504f4c4941",
      }) as unknown as RpcProvider;
  };
  const signing = (seen: { signed?: string }) => {
    const record = seen;
    return {
      ...input,
      reviewedFee: { overallFee: "999999999999999999", unit: "FRI" },
      signAccountHash: async (messageHash: string) => {
        record.signed = messageHash;
        return ["1", "1", "0x1", "0x2"];
      },
    };
  };

  test("returns the hash it signed when the node names it", async () => {
    const seen: { signed?: string } = {};
    const hash = await submitPqDeployment(
      signing(seen),
      ["http://node"],
      acceptingNode(seen, (signed) => signed),
    );
    expect(seen.signed).toBeDefined();
    expect(hash).toBe(seen.signed as string);
  });

  test("journals the hash it signed before the node receives the deployment", async () => {
    const seen: { signed?: string } = {};
    const journaled: string[] = [];
    let journaledWhenSent: readonly string[] = [];
    const hash = await submitPqDeployment(
      {
        ...signing(seen),
        onSigned: async (signed) => {
          expect(signed.nonce).toBe("0x0");
          expect(signed.senderAddress).toBe(input.account.address);
          journaled.push(signed.transactionHash);
        },
      },
      ["http://node"],
      acceptingNode(seen, (signed) => {
        journaledWhenSent = [...journaled];
        return signed;
      }),
    );
    expect(journaledWhenSent).toEqual([hash]);
    expect(hash).toBe(seen.signed as string);
  });

  test("journals once when the node is an RpcProvider, as in production", async () => {
    const seen: { signed?: string } = {};
    const journaled: string[] = [];
    const node = acceptingNode(seen, (signed) => signed);
    const hash = await submitPqDeployment(
      {
        ...signing(seen),
        onSigned: async (signed) => {
          journaled.push(signed.transactionHash);
        },
      },
      ["http://node"],
      (url) => new RpcProvider({ channel: node(url).channel } as never),
    );
    expect(journaled).toEqual([hash]);
  });

  test("a journal that cannot record it sends nothing", async () => {
    const seen: { signed?: string } = {};
    let sent = false;
    await expect(
      submitPqDeployment(
        {
          ...signing(seen),
          onSigned: async () => {
            throw new Error("storage full");
          },
        },
        ["http://node"],
        acceptingNode(seen, (signed) => {
          sent = true;
          return signed;
        }),
      ),
    ).rejects.toThrow(INVOKE_NOT_JOURNALED);
    expect(sent).toBe(false);
  });

  test("a reply naming another hash is indeterminate, never this deployment", async () => {
    const seen: { signed?: string } = {};
    await expect(
      submitPqDeployment(
        signing(seen),
        ["http://node"],
        acceptingNode(seen, () => "0x777"),
      ),
    ).rejects.toBeInstanceOf(IndeterminateRpcWriteError);
  });
});
