/** Exact invoke estimation for deployed and counterfactual accounts. */

import { WalletError } from "@bramble/core/errors";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { PqScheme } from "@bramble/wallet-model/post-quantum";
import type { Strk20Proof } from "@bramble/wallet-protocol/strk20";
import { type Account, type Call, TransactionType } from "starknet";
import { withPqValidationGas } from "../accounts/post-quantum-account";
import { accountDeployment } from "../transactions/deployment";

/**
 * Estimates the exact invocation without signing. For an undeployed account,
 * the node simulates DEPLOY_ACCOUNT followed by INVOKE as one ordered batch so
 * the invocation is estimated against the state in which it will execute.
 * `skipValidate` is false only with a shape-correct query signer; missing or
 * malformed bulk results fail closed.
 */
export const estimateExactInvokeFee = async (
  starknetAccount: Account,
  account: AccountRef,
  calls: readonly Call[],
  proof: Strk20Proof | undefined,
  deployed: boolean,
  skipValidate = true,
  pqScheme?: PqScheme,
): ReturnType<Account["estimateInvokeFee"]> => {
  const estimate = await nodeInvokeEstimate(
    starknetAccount,
    account,
    calls,
    proof,
    deployed,
    skipValidate,
  );
  // A protected account's validation is skipped above (it would need a real
  // post-quantum signer), so its known cost is added to the bounds here,
  // where review and submission both read them. A Sepolia account may still
  // be on the original class, whose Falcon check costs more.
  return pqScheme === undefined
    ? estimate
    : {
        ...estimate,
        resourceBounds: withPqValidationGas(
          estimate.resourceBounds,
          pqScheme,
          account.networkId === "SN_SEPOLIA",
        ),
      };
};

const nodeInvokeEstimate = async (
  starknetAccount: Account,
  account: AccountRef,
  calls: readonly Call[],
  proof: Strk20Proof | undefined,
  deployed: boolean,
  skipValidate: boolean,
): ReturnType<Account["estimateInvokeFee"]> => {
  const details = {
    ...(proof ? { proof: proof.data, proofFacts: [...proof.proof_facts] } : {}),
    skipValidate,
    tip: "0x0",
  } as Parameters<Account["estimateInvokeFee"]>[1];
  if (deployed) {
    return starknetAccount.estimateInvokeFee([...calls], details);
  }
  const deployment = accountDeployment(account);
  const estimates = await starknetAccount.estimateFeeBulk(
    [
      {
        type: TransactionType.DEPLOY_ACCOUNT,
        payload: {
          addressSalt: deployment.addressSalt,
          classHash: deployment.classHash,
          constructorCalldata: [...deployment.constructorCalldata],
          contractAddress: deployment.contractAddress,
        },
      },
      { type: TransactionType.INVOKE, payload: [...calls] },
    ],
    details,
  );
  const estimate = estimates[1];
  if (!estimate) {
    throw new WalletError("The node did not return an invoke fee estimate");
  }
  return estimate;
};
