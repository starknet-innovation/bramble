/**
 * Post-quantum signing for every invoke lane (issue 1140).
 *
 * Wraps the runtime RPC so that an invoke from a protected account — one the
 * vault has a recorded post-quantum signer for — is estimated with that
 * signer's validation gas and signed by the vault's full account signer
 * (`[1, scheme, (r, s)?, ...pq]`). Send, swap, staking and dapp invokes all
 * reach the chain through these two calls, so none of them can send the
 * Stark-only signature a protected account refuses.
 *
 * The signer is recorded only after the chain confirmed protection, so the
 * turn-on transaction itself stays Stark-signed; from its broadcast until the
 * chain settles it, the account signs nothing (see `./pq-guard`). A vault or
 * chain that cannot be read is not guessed around: the lookup fails and the
 * invoke is refused. The unlock passphrase is read from the session at each
 * signature and never stored here.
 */
import { WalletError } from "@bramble/core/errors";
import type { InvokeInput } from "@bramble/starknet/rpc-submit";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import type { PassiveUnlockSession } from "../runtime/session";
import { type PqGuardDeps, requiredPqSigner } from "./pq-guard";
import type { WalletStatusReader } from "./wallet-reader";

/** The guard's collaborators plus the vault's account signer. */
export type PqSigningDeps = Omit<PqGuardDeps, "wallet"> & {
  readonly wallet: PqGuardDeps["wallet"] & Pick<WalletStatusReader, "signAccountHash">;
};

const withSigner = async (
  input: InvokeInput,
  deps: PqSigningDeps,
  session: PassiveUnlockSession,
): Promise<InvokeInput> => {
  const { account } = input;
  if (input.pq || account.accountContractType !== "openzeppelin") {
    return input;
  }
  const vaultPassphrase = session.peekPassphrase();
  if (vaultPassphrase === null) {
    return input;
  }
  const signer = await requiredPqSigner(deps, account, vaultPassphrase);
  const signAccountHash = deps.wallet.signAccountHash;
  if (!signer) {
    return input;
  }
  if (!signAccountHash) {
    throw new WalletError("Quantum protection isn't available for this account");
  }
  return {
    ...input,
    pq: {
      scheme: signer.scheme,
      signAccountHash: (messageHash) => {
        const current = session.peekPassphrase();
        if (current === null) {
          throw new WalletError("wallet locked");
        }
        return signAccountHash({ accountId: account.id, messageHash, vaultPassphrase: current });
      },
    },
  };
};

/**
 * The runtime RPC with protected accounts' invokes estimated and signed
 * post-quantum. Each invoke from an own account is first settled by
 * {@link requiredPqSigner}, which refuses rather than sign Stark-only for an
 * account the chain shows protected or a turn-on that is still pending.
 */
export const withPostQuantumSigning = (
  rpc: RuntimeRpc,
  deps: Omit<PqSigningDeps, "runtimeRpc">,
  session: PassiveUnlockSession,
): RuntimeRpc => {
  const guarded = { ...deps, runtimeRpc: rpc };
  return {
    ...rpc,
    estimateInvokeFee: async (input) =>
      rpc.estimateInvokeFee(await withSigner(input, guarded, session)),
    submitInvokeTransaction: async (input) =>
      rpc.submitInvokeTransaction(await withSigner(input, guarded, session)),
  };
};

/**
 * The full account signer of a protected account, or null for any other
 * account. Off-chain signatures a dapp or relayer later checks against the
 * account (SNIP-12 typed data, SNIP-9 outside execution) use it in place of
 * the bare `[r, s]`, which a protected account's `is_valid_signature`
 * refuses. Settled by {@link requiredPqSigner} first, so an account protected
 * on chain but not yet recorded, or with a turn-on pending, never gets `[r, s]`.
 */
export const protectedAccountSigner = async (
  deps: PqSigningDeps,
  account: Parameters<typeof requiredPqSigner>[1] & Pick<AccountRef, "id">,
  vaultPassphrase: string,
): Promise<((messageHash: string) => Promise<readonly string[]>) | null> => {
  if (account.accountContractType !== "openzeppelin") {
    return null;
  }
  const signer = await requiredPqSigner(deps, account, vaultPassphrase);
  const signAccountHash = deps.wallet.signAccountHash;
  if (!signer) {
    return null;
  }
  if (!signAccountHash) {
    throw new WalletError("Quantum protection isn't available for this account");
  }
  return (messageHash) => signAccountHash({ accountId: account.id, messageHash, vaultPassphrase });
};
