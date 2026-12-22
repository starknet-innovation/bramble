/**
 * Starknet L1 half of the Krusty KMS adapter (issue 1230): the public key and
 * address of an L1 account, derived from the recovery phrase.
 *
 * Feature-detected, never required: a Krusty build without `l1PublicKey` and
 * `l1Address` yields no L1 member, so the port reports the capability as
 * absent and every caller fails closed. Every input and output is checked
 * here. The address is computed by Krusty from the key Krusty returned, never
 * from a value a caller supplies, and no secret leaves the module.
 */
import { WalletError } from "@bramble/core/errors";
import { ownField } from "@bramble/core/json";
import type { KmsPort } from "@bramble/vault/kms-port";
import { isL1AccountIndex, isL1Scheme } from "@bramble/wallet-model/l1-account";
import { isL1Bytes32, parseL1Address } from "@bramble/wallet-model/l1-network";
import { isMnemonicPassphrase, isMnemonicText } from "@bramble/wallet-model/passphrase";

type Callable = (...args: unknown[]) => unknown;

/**
 * The L1 member of the port for `module`, or none when the module lacks
 * either export. `ready` is the adapter's WASM initialisation.
 */
export const l1Accounts = (
  module: Record<string, unknown>,
  ready: Promise<unknown>,
): Pick<KmsPort, "deriveL1Account"> => {
  const l1PublicKey = ownField(module, "l1PublicKey");
  const l1Address = ownField(module, "l1Address");
  if (typeof l1PublicKey !== "function" || typeof l1Address !== "function") {
    return {};
  }
  return {
    async deriveL1Account(mnemonic, scheme, accountIndex, passphrase) {
      await ready;
      if (
        !isMnemonicText(mnemonic) ||
        !isMnemonicPassphrase(passphrase) ||
        !isL1Scheme(scheme) ||
        !isL1AccountIndex(accountIndex)
      ) {
        throw new WalletError("Invalid Starknet L1 key input");
      }
      const publicKey = await (l1PublicKey as Callable)(mnemonic, scheme, accountIndex, passphrase);
      if (!isL1Bytes32(publicKey)) {
        throw new WalletError("Krusty KMS returned an invalid Starknet L1 public key");
      }
      const address = parseL1Address(await (l1Address as Callable)(scheme, publicKey));
      if (address === null || address === publicKey) {
        throw new WalletError("Krusty KMS returned an invalid Starknet L1 address");
      }
      return { accountIndex, address, publicKey, scheme };
    },
  };
};
