/**
 * A created protected account (issue 1140) deploys only through its own
 * reviewed step: its first deployment is signed post-quantum from Settings →
 * Deploy account. Folding it into a send would try the ordinary deployment,
 * whose address never matches, so the Send review and the platform gate refuse
 * it before anything is estimated or signed, with the same deploy-first
 * answer every surface already gives an undeployed Braavos account. A deployed
 * protected account and plain OpenZeppelin accounts are untouched.
 */
import { describe, expect, test } from "bun:test";
import { defaultWalletPreferences } from "@bramble/settings/preferences";
import {
  isDeployFirstAccount,
  refuseUndeployedBraavos,
  UndeployedBraavosError,
  UndeployedPqAccountError,
} from "@bramble/starknet/deployment";
import { UNDEPLOYED_BRAAVOS_REFUSAL } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { pqAccountClassHash } from "@bramble/wallet-model/post-quantum";
import {
  PQ_TURNING_ON,
  PqSigningRefusal,
} from "../../../apps/extension/src/background/accounts/pq-activation-lock";
import { estimateInvokeApprovalFee } from "../../../apps/extension/src/background/approvals/invoke-fee-review";
import type { RuntimeRpc } from "../../../apps/extension/src/background/runtime/runtime-rpc";
import { reviewWalletFundedFees } from "../../../apps/extension/src/background/transactions/transfer-fee-review";
import { invokeAccount } from "../../support/invoke-approval-harness";
import { makeRuntimeRpc } from "../../support/runtime-rpc-stub";

const PQ_CLASS = pqAccountClassHash("SN_SEPOLIA") as string;
const protectedAccount = { ...invokeAccount, classHash: PQ_CLASS } as AccountRef;
const CALL = { calldata: [], contractAddress: "0x123", entrypoint: "transfer" };
const FEE = { overallFee: "1", unit: "FRI" } as const;

const recordingRpc = (deployed: boolean) => {
  const estimates: string[] = [];
  const rpc = makeRuntimeRpc({
    async estimateAccountDeploymentFee() {
      estimates.push("deployment");
      return FEE;
    },
    async estimateInvokeFee() {
      estimates.push("invoke");
      return FEE;
    },
    async getDeploymentStatus() {
      return deployed;
    },
  });
  return { estimates, rpc };
};

const review = (rpc: RuntimeRpc, account: AccountRef) =>
  reviewWalletFundedFees(rpc, {
    account,
    calls: [CALL],
    rpcUrls: ["https://rpc.example"],
    signHash: async () => ({ publicKey: account.publicKeyX, r: "0x1", s: "0x2" }),
  });

describe("undeployed created protected accounts", () => {
  test("the Send review says to deploy first and estimates nothing", async () => {
    const { estimates, rpc } = recordingRpc(false);
    const refusal = review(rpc, protectedAccount);
    await expect(refusal).rejects.toBeInstanceOf(UndeployedPqAccountError);
    // Every surface that answers the Braavos refusal answers this one too.
    await expect(refusal).rejects.toBeInstanceOf(UndeployedBraavosError);
    await expect(refusal).rejects.toThrow(UNDEPLOYED_BRAAVOS_REFUSAL);
    expect(estimates).toEqual([]);
  });

  test("a deployed protected account reviews normally", async () => {
    const { estimates, rpc } = recordingRpc(true);
    const result = await review(rpc, protectedAccount);
    expect(result.requiresDeployment).toBe(false);
    expect(estimates).toEqual(["invoke"]);
  });

  test("the platform gate refuses only the undeployed protected account", () => {
    expect(() => refuseUndeployedBraavos(protectedAccount, false)).toThrow(
      UndeployedPqAccountError,
    );
    expect(() => refuseUndeployedBraavos(protectedAccount, true)).not.toThrow();
    expect(() => refuseUndeployedBraavos(invokeAccount, false)).not.toThrow();
    expect(isDeployFirstAccount(protectedAccount)).toBe(true);
    expect(isDeployFirstAccount(invokeAccount)).toBe(false);
  });
});

describe("a signing-policy refusal during a fee review", () => {
  test("keeps its words instead of degrading to fee unavailable", async () => {
    const rpc = makeRuntimeRpc({
      async estimateInvokeFee() {
        throw new PqSigningRefusal(PQ_TURNING_ON);
      },
      async getDeploymentStatus() {
        return true;
      },
    });
    await expect(review(rpc, invokeAccount as AccountRef)).rejects.toThrow(PQ_TURNING_ON);
  });

  test("a dapp approval shows its words on a retryable failed fee", async () => {
    const approvalFee = (rpc: RuntimeRpc, signer: () => never | undefined) =>
      estimateInvokeApprovalFee(
        { runtimeRpc: rpc },
        {
          account: invokeAccount,
          calls: [CALL],
          gaslessSigning: async () => "stark",
          preferences: defaultWalletPreferences(),
          signer: () => {
            signer();
            return async () => ({ publicKey: invokeAccount.publicKeyX, r: "0x1", s: "0x2" });
          },
        },
      );
    const refusing = makeRuntimeRpc({
      async estimateInvokeFee() {
        throw new PqSigningRefusal(PQ_TURNING_ON);
      },
      async getDeploymentStatus() {
        return true;
      },
    });
    const expected = {
      feeEstimateDetail: PQ_TURNING_ON,
      feeEstimateFailed: true,
      feeEstimatePending: false,
      fee: null,
    };
    expect(await approvalFee(refusing, () => undefined)).toMatchObject(expected);
    // A refusal raised while building the signer reads the same way.
    const { rpc } = recordingRpc(true);
    expect(
      await approvalFee(rpc, () => {
        throw new PqSigningRefusal(PQ_TURNING_ON);
      }),
    ).toMatchObject(expected);
  });
});
