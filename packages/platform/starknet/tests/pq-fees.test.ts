/**
 * Post-quantum fees (issue 1140): a protected account's estimate carries its
 * validation gas, a new protected account's deploy also gets the Falcon L1
 * data floor, and a deployment refuses before signing without a review.
 */
import { describe, expect, test } from "bun:test";
import { pqAccountDeployment, withPqDeployBounds } from "@bramble/starknet/post-quantum-account";
import { submitPqDeployment } from "@bramble/starknet/pq-deployment";
import type { Account, RpcProvider } from "starknet";
import { estimateExactInvokeFee } from "../src/rpc/invoke-fee";

const bounds = {
  l1_data_gas: { max_amount: 128n, max_price_per_unit: 7n },
  l1_gas: { max_amount: 0n, max_price_per_unit: 5n },
  l2_gas: { max_amount: "0x1e8480", max_price_per_unit: 3n },
};
const CLASS = "0x11c4e33b11eae2f9d15a04b580ce9b925f37ce863990508e079a1dedbc35908";
const SLH_KEY = ["0x101", "0x102"];

describe("post-quantum fee bounds", () => {
  test("deploy bounds add validation gas and the Falcon L1 data floor", () => {
    const falcon = withPqDeployBounds(bounds, 2);
    expect(falcon.l2_gas.max_amount).toBe(2_000_000n + 54_000_000n);
    expect(falcon.l1_data_gas).toEqual({ max_amount: 4_000n, max_price_per_unit: 7n });
    const slh = withPqDeployBounds(
      { ...bounds, l1_data_gas: { max_amount: 5_000n, max_price_per_unit: 7n } },
      1,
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
});
