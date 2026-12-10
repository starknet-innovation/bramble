/**
 * Deployment of a new protected account (issue 1140): the Bramble
 * post-quantum class with constructor `(stark_key, scheme, mode, pq_key)`.
 *
 * Estimated with validation skipped (the deploy is authorised by a post-quantum key, and
 * signing one for a quote takes seconds), then raised by the known validation
 * gas and the Falcon L1 data floor through {@link withPqDeployBounds}. Review
 * and submission read the same raised bounds, and a submission whose bounds
 * have outrun the reviewed fee is refused before anything is signed.
 */
import { WalletError } from "@bramble/core/errors";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS, sameFelt } from "@bramble/wallet-model/networks";
import type { PqMode, PqScheme } from "@bramble/wallet-model/post-quantum";
import type { Account, RpcProvider } from "starknet";
import {
  type PqAccountHashSigner,
  pqAccountDeployment,
  pqStarknetAccount,
  withPqDeployBounds,
} from "../accounts/post-quantum-account";
import {
  authorizedSpendFor,
  exceedsReviewedFee,
  type FeeEstimate,
  reviewedSpendFor,
} from "../rpc/fee-bounds";
import { matchingAcceptedRpcWriteHash, withRpcFallback, withRpcWrite } from "../rpc/provider";
import { type DeployJournal, journaledDeployProvider } from "./deploy-journal";
import { REVIEWED_DEPLOYMENT_FEE_EXCEEDED, REVIEWED_DEPLOYMENT_FEE_REQUIRED } from "./deployment";

/** A new protected account: its record, class and post-quantum signer. */
export type PqDeployableAccount = {
  readonly account: Pick<AccountRef, "address" | "networkId" | "publicKeyX">;
  readonly mode: PqMode;
  readonly pqClassHash: string;
  readonly pqPublicKey: readonly string[];
  readonly scheme: PqScheme;
};

const payloadFor = (input: PqDeployableAccount) => {
  const deployment = pqAccountDeployment(
    input.account.publicKeyX,
    input.scheme,
    input.mode,
    input.pqPublicKey,
    input.pqClassHash,
  );
  if (!sameFelt(deployment.contractAddress, input.account.address)) {
    throw new WalletError("Account deployment parameters do not match the stored address");
  }
  return {
    addressSalt: deployment.addressSalt,
    classHash: deployment.classHash,
    constructorCalldata: [...deployment.constructorCalldata],
    contractAddress: deployment.contractAddress,
  };
};

const raisedEstimate = async (starknetAccount: Account, input: PqDeployableAccount) => {
  const estimate = await starknetAccount.estimateAccountDeployFee(payloadFor(input), {
    skipValidate: true,
    tip: "0x0",
  });
  return {
    ...estimate,
    resourceBounds: withPqDeployBounds(estimate.resourceBounds, input.scheme, input.pqClassHash),
  };
};

/** The reviewed deployment fee of a new protected account. Signs nothing. */
export const estimatePqDeploymentFee = (
  input: PqDeployableAccount,
  rpcUrls: readonly string[],
  signAccountHash: PqAccountHashSigner,
  makeProvider?: (nodeUrl: string) => RpcProvider,
): Promise<FeeEstimate> =>
  withRpcFallback(
    rpcUrls,
    async (provider) =>
      reviewedSpendFor(
        await raisedEstimate(
          pqStarknetAccount(
            provider,
            input.account.address,
            input.account.publicKeyX,
            signAccountHash,
          ),
          input,
        ),
        "standard",
      ),
    makeProvider,
  );

/**
 * Deploys a new protected account within `reviewedFee`. Returns the accepted
 * transaction hash, which must be the hash the vault signed (any other reply
 * is indeterminate, never recorded as this deployment); refuses before signing when the fee was not reviewed, has
 * outrun the review, or `isAuthorized` (the session that reviewed it) no
 * longer holds right before signing and sending. The signer is expected to
 * recheck it once signing finishes, since that takes seconds. `onSigned` is
 * awaited with the signed hash before anything is sent, as for an invoke.
 */
export const submitPqDeployment = (
  input: PqDeployableAccount & {
    readonly isAuthorized?: () => boolean;
    readonly onSigned?: DeployJournal;
    readonly reviewedFee: FeeEstimate | undefined;
    readonly signAccountHash: PqAccountHashSigner;
  },
  rpcUrls: readonly string[],
  makeProvider?: (nodeUrl: string) => RpcProvider,
): Promise<string> =>
  withRpcWrite(
    rpcUrls,
    STARKNET_NETWORKS[input.account.networkId].chainId,
    async (provider) => {
      if (!input.reviewedFee) {
        throw new WalletError(REVIEWED_DEPLOYMENT_FEE_REQUIRED);
      }
      // The hash the vault signed: the node's reply must name it, as the
      // ordinary deploy's must, or the outcome is indeterminate.
      let signedHash: string | undefined;
      const starknetAccount = pqStarknetAccount(
        journaledDeployProvider(provider, input.account.address, () => signedHash, input.onSigned),
        input.account.address,
        input.account.publicKeyX,
        async (messageHash) => {
          const signed = await input.signAccountHash(messageHash);
          signedHash = messageHash;
          return signed;
        },
      );
      const estimate = await raisedEstimate(starknetAccount, input);
      const authorized = authorizedSpendFor(estimate, "standard");
      if (!authorized || exceedsReviewedFee(input.reviewedFee, authorized)) {
        throw new WalletError(REVIEWED_DEPLOYMENT_FEE_EXCEEDED);
      }
      if (input.isAuthorized && !input.isAuthorized()) {
        throw new WalletError("wallet locked");
      }
      const submitted = await starknetAccount.deployAccount(payloadFor(input), {
        resourceBounds: estimate.resourceBounds,
        tip: "0x0",
      } as Parameters<Account["deployAccount"]>[1]);
      return matchingAcceptedRpcWriteHash(submitted.transaction_hash, signedHash);
    },
    makeProvider,
  );
