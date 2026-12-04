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
 * turn-on transaction itself stays Stark-signed. A locked session or a vault
 * that cannot be read is not guessed around: the signer lookup fails and the
 * invoke is refused. The unlock passphrase is read from the session at each
 * signature and never stored here.
 */
import { WalletError } from "@bramble/core/errors";
import type { InvokeInput } from "@bramble/starknet/rpc-submit";
import type { RuntimeRpc } from "../runtime/runtime-rpc";
import type { PassiveUnlockSession } from "../runtime/session";
import type { WalletStatusReader } from "./wallet-reader";

type PqWallet = Pick<WalletStatusReader, "readPqSigners" | "signAccountHash">;

const withSigner = async (
  input: InvokeInput,
  wallet: PqWallet,
  session: PassiveUnlockSession,
): Promise<InvokeInput> => {
  const { account } = input;
  if (input.pq || account.accountContractType !== "openzeppelin" || !wallet.readPqSigners) {
    return input;
  }
  const vaultPassphrase = session.peekPassphrase();
  if (vaultPassphrase === null) {
    return input;
  }
  const signer = (await wallet.readPqSigners(vaultPassphrase))[account.id];
  const signAccountHash = wallet.signAccountHash;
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

/** The runtime RPC with protected accounts' invokes estimated and signed post-quantum. */
export const withPostQuantumSigning = (
  rpc: RuntimeRpc,
  wallet: PqWallet,
  session: PassiveUnlockSession,
): RuntimeRpc => ({
  ...rpc,
  estimateInvokeFee: async (input) =>
    rpc.estimateInvokeFee(await withSigner(input, wallet, session)),
  submitInvokeTransaction: async (input) =>
    rpc.submitInvokeTransaction(await withSigner(input, wallet, session)),
});
