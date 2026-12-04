/**
 * Starknet-side post-quantum account values: the proof-of-possession message
 * a new post-quantum key signs, the exact multicall that turns protection on
 * for an existing OpenZeppelin account, the address of a new protected
 * account, and the on-chain check that protection is really active.
 *
 * Nothing here signs. The vault produces signatures through Krusty KMS; this
 * module fixes what is signed and sent, and refuses to call an account
 * protected on anything weaker than state read back from the chain.
 */

import { WalletError } from "@bramble/core/errors";
import { canonicalFelt, sameFelt } from "@bramble/wallet-model/networks";
import {
  isPqMode,
  isPqPublicKey,
  isPqScheme,
  isPqSignature,
  PQ_VALIDATION_L2_GAS,
  type PqMode,
  type PqScheme,
  pqConstructorCalldata,
} from "@bramble/wallet-model/post-quantum";
import { type Call, hash, type RpcProvider, shortString } from "starknet";

/** Domain tag of the message a new post-quantum key signs (contract `proof.cairo`). */
export const PQ_KEY_PROOF_DOMAIN = "bramble.pq.accept_pq_key.v1";

const hex = (value: number): string => `0x${value.toString(16)}`;

/**
 * The message a new post-quantum key signs before an account starts requiring
 * it: `poseidon(domain, chain_id, account, scheme, len, ...public_key)`. It
 * binds the chain and the account, so a proof made for one is useless for
 * another. Matches `pq_key_proof_hash` in the contract.
 */
export const pqKeyProofHash = (
  chainId: string,
  accountAddress: string,
  scheme: PqScheme,
  publicKey: readonly string[],
): string => {
  if (!isPqPublicKey(scheme, publicKey)) {
    throw new WalletError("post-quantum public key has the wrong shape");
  }
  const chain = canonicalFelt(chainId);
  const account = canonicalFelt(accountAddress);
  if (chain === null || account === null) {
    throw new WalletError("Invalid chain or account for a post-quantum key proof");
  }
  return hash.computePoseidonHashOnElements([
    shortString.encodeShortString(PQ_KEY_PROOF_DOMAIN),
    chain,
    account,
    hex(scheme),
    hex(publicKey.length),
    ...publicKey,
  ]);
};

/** Inputs to turn protection on for an existing OpenZeppelin account. */
export type PqUpgradeInput = {
  readonly accountAddress: string;
  readonly mode: PqMode;
  readonly pqClassHash: string;
  readonly proof: readonly string[];
  readonly publicKey: readonly string[];
  readonly scheme: PqScheme;
};

/**
 * Exactly `[upgrade(pq class), initialize_pq(scheme, mode, key, proof)]`, both
 * to the account itself. Nothing else may share this transaction: the batch is
 * authorised by the Stark key alone, so a call placed after `initialize_pq`
 * would not be covered by the new post-quantum signer (contract README,
 * "Security notes").
 */
export const pqUpgradeCalls = (input: PqUpgradeInput): readonly Call[] => {
  if (!isPqScheme(input.scheme) || !isPqMode(input.mode)) {
    throw new WalletError("Unknown post-quantum scheme or mode");
  }
  if (!isPqPublicKey(input.scheme, input.publicKey)) {
    throw new WalletError("post-quantum public key has the wrong shape");
  }
  if (!isPqSignature(input.scheme, input.proof)) {
    throw new WalletError("post-quantum key proof has the wrong shape");
  }
  const classHash = canonicalFelt(input.pqClassHash);
  const account = canonicalFelt(input.accountAddress);
  if (classHash === null || account === null) {
    throw new WalletError("Invalid account or class for quantum protection");
  }
  return [
    { calldata: [classHash], contractAddress: account, entrypoint: "upgrade" },
    {
      calldata: [
        hex(input.scheme),
        hex(input.mode),
        hex(input.publicKey.length),
        ...input.publicKey,
        hex(input.proof.length),
        ...input.proof,
      ],
      contractAddress: account,
      entrypoint: "initialize_pq",
    },
  ];
};

/** Deployment inputs of a new protected account. */
export type PqDeployment = {
  readonly addressSalt: string;
  readonly classHash: string;
  readonly constructorCalldata: readonly string[];
  readonly contractAddress: string;
};

/**
 * The deployment of a new protected account. The salt is the account's Stark
 * public key in both modes, so recovery re-derives the address from the
 * phrase alone; a post-quantum-only account stores no Stark key, but the
 * salt still commits to it.
 */
export const pqAccountDeployment = (
  starkPublicKey: string,
  scheme: PqScheme,
  mode: PqMode,
  pqPublicKey: readonly string[],
  pqClassHash: string,
): PqDeployment => {
  const salt = canonicalFelt(starkPublicKey);
  const classHash = canonicalFelt(pqClassHash);
  if (salt === null || salt === "0x0" || classHash === null) {
    throw new WalletError("Invalid key or class for a protected account");
  }
  const constructorCalldata = pqConstructorCalldata(salt, scheme, mode, pqPublicKey);
  const contractAddress = hash.calculateContractAddressFromHash(
    salt,
    classHash,
    [...constructorCalldata],
    0,
  );
  return { addressSalt: salt, classHash, constructorCalldata, contractAddress };
};

/** What the chain says about an account's post-quantum signer. */
export type PqOnChainState =
  | { readonly status: "protected"; readonly mode: PqMode; readonly scheme: PqScheme }
  | { readonly status: "unprotected" };

/**
 * Reads the account's class and post-quantum scheme back from the chain. The
 * account counts as protected only when it runs `pqClassHash` AND reports the
 * scheme the wallet set; anything else (another class, scheme 0, an error) is
 * "unprotected", never assumed. RPC failures propagate.
 */
export const readPqOnChainState = async (
  provider: RpcProvider,
  accountAddress: string,
  pqClassHash: string,
): Promise<PqOnChainState> => {
  const classHash = await provider.getClassHashAt(accountAddress, "latest");
  if (!sameFelt(classHash, pqClassHash)) {
    return { status: "unprotected" };
  }
  const [schemeResult, modeResult] = await Promise.all([
    provider.callContract(
      { calldata: [], contractAddress: accountAddress, entrypoint: "get_pq_scheme" },
      "latest",
    ),
    provider.callContract(
      { calldata: [], contractAddress: accountAddress, entrypoint: "get_pq_mode" },
      "latest",
    ),
  ]);
  const scheme = Number(BigInt(schemeResult[0] ?? "0x0"));
  const mode = Number(BigInt(modeResult[0] ?? "0x0"));
  return isPqScheme(scheme) && isPqMode(mode)
    ? { mode, scheme, status: "protected" }
    : { status: "unprotected" };
};

/**
 * Whether the chain shows exactly the protection the wallet just turned on.
 * The wallet shows an account as protected only after this returns true.
 */
export const isProtectionConfirmed = (
  state: PqOnChainState,
  expected: { readonly mode: PqMode; readonly scheme: PqScheme },
): boolean =>
  state.status === "protected" && state.scheme === expected.scheme && state.mode === expected.mode;

/** Resource bounds as starknet.js 10 takes them (bigint amounts and prices). */
type Bounds = Readonly<
  Record<
    "l1_data_gas" | "l1_gas" | "l2_gas",
    { readonly max_amount: bigint; readonly max_price_per_unit: bigint }
  >
>;

/**
 * Bounds from an estimate taken with validation skipped, raised by the L2 gas
 * the post-quantum `__validate__` costs. Without it the estimate misses 30–51M
 * L2 gas (measured on Sepolia) and the node refuses the transaction. Prices
 * are kept; only the amount the transaction may burn grows, so the reviewed
 * fee must be computed from the returned bounds, never from the estimate.
 */
export const withPqValidationGas = (bounds: Bounds, scheme: PqScheme): Bounds => ({
  ...bounds,
  l2_gas: {
    ...bounds.l2_gas,
    max_amount: bounds.l2_gas.max_amount + PQ_VALIDATION_L2_GAS[scheme],
  },
});

/**
 * The post-quantum public key an account reports on chain (empty before one is
 * set). Recovery compares it with the key the phrase re-derives for the
 * on-chain scheme, and records the account as protected only on a match.
 */
export const readPqPublicKey = async (
  provider: RpcProvider,
  accountAddress: string,
): Promise<readonly string[]> => {
  const result = await provider.callContract(
    { calldata: [], contractAddress: accountAddress, entrypoint: "get_pq_public_key" },
    "latest",
  );
  const length = Number(BigInt(result[0] ?? "0x0"));
  const felts = result.slice(1).map((felt) => canonicalFelt(felt));
  if (felts.length !== length || felts.some((felt) => felt === null)) {
    throw new WalletError("Account returned a malformed post-quantum key");
  }
  return felts as string[];
};
