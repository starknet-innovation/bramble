/**
 * Post-quantum half of the Krusty KMS adapter (issue 1140): the account
 * signers for SLH-DSA-BLAKE2s-128s and Falcon-512.
 *
 * Feature-detected, never required: a Krusty build without `pqPublicKey` and
 * `signPqHash` (every release before krusty-kms 284) yields no post-quantum
 * members at all, so the port reports the capability as absent and every
 * caller fails closed. A build with only one of the two exports is treated
 * the same way, since signing for a key the wallet cannot also derive (or the
 * reverse) is never useful. Every input and output is checked here; the
 * shapes come from the account contract (`@bramble/wallet-model/post-quantum`).
 */
import { WalletError } from "@bramble/core/errors";
import { ownField } from "@bramble/core/json";
import type { KmsPort } from "@bramble/vault/kms-port";
import { canonicalFelt, isStarkFieldElement } from "@bramble/wallet-model/networks";
import { isMnemonicPassphrase, isMnemonicText } from "@bramble/wallet-model/passphrase";
import {
  isPqPublicKey,
  isPqScheme,
  isPqSignature,
  type PqScheme,
} from "@bramble/wallet-model/post-quantum";

type Callable = (...args: unknown[]) => unknown;

const isLadderIndex = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff;

// Krusty returns `0x` hex strings; canonicalise so the felts compare and
// serialise exactly like every other felt the wallet holds.
const canonicalList = (value: unknown): string[] | null =>
  Array.isArray(value) &&
  value.every((felt) => typeof felt === "string" && isStarkFieldElement(felt))
    ? value.map((felt) => canonicalFelt(felt as string) as string)
    : null;

const checkedInput = (
  mnemonic: string,
  scheme: PqScheme,
  ladderIndex: number,
  passphrase: string | undefined,
): void => {
  if (
    !isMnemonicText(mnemonic) ||
    !isMnemonicPassphrase(passphrase) ||
    !isPqScheme(scheme) ||
    !isLadderIndex(ladderIndex)
  ) {
    throw new WalletError("Invalid post-quantum key input");
  }
};

/**
 * The post-quantum members of the port for `module`, or none when the module
 * lacks either export. `ready` is the adapter's WASM initialisation.
 */
export const postQuantumSigners = (
  module: Record<string, unknown>,
  ready: Promise<unknown>,
): Pick<KmsPort, "derivePqPublicKey" | "signPqHash"> => {
  const pqPublicKey = ownField(module, "pqPublicKey");
  const signPqHash = ownField(module, "signPqHash");
  if (typeof pqPublicKey !== "function" || typeof signPqHash !== "function") {
    return {};
  }
  return {
    async derivePqPublicKey(mnemonic, scheme, ladderIndex, passphrase) {
      await ready;
      checkedInput(mnemonic, scheme, ladderIndex, passphrase);
      const key = canonicalList(
        await (pqPublicKey as Callable)(mnemonic, scheme, ladderIndex, passphrase),
      );
      if (key === null || !isPqPublicKey(scheme, key)) {
        throw new WalletError("Krusty KMS returned an invalid post-quantum public key");
      }
      return key;
    },
    async signPqHash(mnemonic, scheme, ladderIndex, messageHash, passphrase) {
      await ready;
      checkedInput(mnemonic, scheme, ladderIndex, passphrase);
      if (!isStarkFieldElement(messageHash)) {
        throw new WalletError("Invalid post-quantum signing input");
      }
      const signature = canonicalList(
        await (signPqHash as Callable)(mnemonic, scheme, ladderIndex, messageHash, passphrase),
      );
      if (signature === null || !isPqSignature(scheme, signature)) {
        throw new WalletError("Krusty KMS returned an invalid post-quantum signature");
      }
      return signature;
    },
  };
};
