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
  LEGACY_SEPOLIA_FALCON_VALIDATION_L2_GAS,
  LEGACY_SEPOLIA_PQ_CLASS,
  PQ_DEPLOY_MIN_L1_DATA_GAS,
  PQ_SCHEME_FALCON,
  PQ_VALIDATION_L2_GAS,
  type PqMode,
  type PqScheme,
  pqAccountClassHash,
  pqConstructorCalldata,
} from "@bramble/wallet-model/post-quantum";
import { Account, type Call, hash, num, type RpcProvider, Signer, shortString } from "starknet";
import { withPinnedBlock } from "../rpc/pinned-block";
import { isContractNotFoundError } from "../rpc/rpc-not-found";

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
  | { readonly status: "unprotected" }
  | { readonly status: "undeployed" };

/**
 * Reads the account's class and post-quantum scheme back from the chain at
 * `blockId` ("latest" by default; {@link readPqObservation} pins one block).
 * The account counts as protected only when it runs `pqClassHash` AND reports
 * the scheme the wallet set; another class or scheme 0 is "unprotected", never
 * assumed. "Undeployed" only when the node positively answers contract not
 * found; every other RPC failure propagates, never read as undeployed.
 */
export const readPqOnChainState = async (
  provider: RpcProvider,
  accountAddress: string,
  pqClassHash: string,
  blockId = "latest",
): Promise<PqOnChainState> => {
  const classHash = await provider.getClassHashAt(accountAddress, blockId).catch((error) => {
    if (isContractNotFoundError(error)) return null;
    throw error;
  });
  if (classHash === null) {
    return { status: "undeployed" };
  }
  if (!sameFelt(classHash, pqClassHash)) {
    const sepoliaClass = pqAccountClassHash("SN_SEPOLIA");
    const legacy =
      sepoliaClass !== null &&
      sameFelt(pqClassHash, sepoliaClass) &&
      sameFelt(classHash, LEGACY_SEPOLIA_PQ_CLASS) &&
      sameFelt(await provider.getChainId(), shortString.encodeShortString("SN_SEPOLIA"));
    if (!legacy) return { status: "unprotected" };
  }
  const [schemeResult, modeResult] = await Promise.all([
    provider.callContract(
      { calldata: [], contractAddress: accountAddress, entrypoint: "get_pq_scheme" },
      blockId,
    ),
    provider.callContract(
      { calldata: [], contractAddress: accountAddress, entrypoint: "get_pq_mode" },
      blockId,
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

type Resource = { readonly max_amount: unknown; readonly max_price_per_unit: unknown };

/** Resource bounds as a node estimate carries them (bigint, number or hex amounts). */
export type PqBounds = Readonly<Record<"l1_data_gas" | "l1_gas" | "l2_gas", Resource>>;

const amount = (value: unknown): bigint =>
  typeof value === "bigint" || typeof value === "number" || typeof value === "string"
    ? BigInt(value)
    : 0n;

const resource = (value: Resource, maxAmount: bigint) => ({
  max_amount: maxAmount,
  max_price_per_unit: amount(value.max_price_per_unit),
});

/**
 * Bounds from an estimate taken with validation skipped, raised by the L2 gas
 * the post-quantum `__validate__` costs. Without it the estimate misses about
 * 31M L2 gas (47M to 51M for Falcon on the original Sepolia class) and the
 * node refuses the transaction. `legacyClass` is true where the account may be
 * on that original class, which keeps the higher Falcon floor. Prices are
 * kept; only the amount the transaction may burn grows, and review and
 * submission both apply it, so the reviewed fee and the signed bounds agree.
 */
export const withPqValidationGas = (bounds: PqBounds, scheme: PqScheme, legacyClass: boolean) => {
  const validation =
    legacyClass && scheme === PQ_SCHEME_FALCON
      ? LEGACY_SEPOLIA_FALCON_VALIDATION_L2_GAS
      : PQ_VALIDATION_L2_GAS[scheme];
  return {
    l1_data_gas: resource(bounds.l1_data_gas, amount(bounds.l1_data_gas.max_amount)),
    l1_gas: resource(bounds.l1_gas, amount(bounds.l1_gas.max_amount)),
    l2_gas: resource(bounds.l2_gas, amount(bounds.l2_gas.max_amount) + validation),
  };
};

/**
 * Deploy bounds for a new protected account: the validation gas above (its
 * `__validate_deploy__` checks the post-quantum signer) and an L1 data gas
 * floor, since a Falcon constructor writes a 29-felt key (~3,520 measured)
 * and a bound below that fails on chain.
 */
export const withPqDeployBounds = (bounds: PqBounds, scheme: PqScheme, pqClassHash: string) => {
  const raised = withPqValidationGas(
    bounds,
    scheme,
    sameFelt(pqClassHash, LEGACY_SEPOLIA_PQ_CLASS),
  );
  const floor = PQ_DEPLOY_MIN_L1_DATA_GAS[scheme];
  return {
    ...raised,
    l1_data_gas: {
      ...raised.l1_data_gas,
      max_amount: raised.l1_data_gas.max_amount > floor ? raised.l1_data_gas.max_amount : floor,
    },
  };
};

/** Signs one account transaction hash with a protected account's full signer. */
export type PqAccountHashSigner = (messageHash: string) => Promise<readonly string[]>;

/**
 * starknet.js signer for a protected account: every transaction and deploy
 * hash is signed by the vault's `signAccountHash`, which returns the whole
 * `[1, scheme, (r, s)?, ...pq]` array. Nothing here holds key material.
 */
export class PqStarknetSigner extends Signer {
  public constructor(
    private readonly publicKey: string,
    private readonly signAccountHash: PqAccountHashSigner,
  ) {
    super("0x1");
  }

  public override async getPubKey(): Promise<string> {
    return this.publicKey;
  }

  protected override async signRaw(messageHash: string): Promise<string[]> {
    return [...(await this.signAccountHash(num.toHex(messageHash)))];
  }
}

/** A starknet.js account that signs through {@link PqStarknetSigner}. */
export const pqStarknetAccount = (
  provider: RpcProvider,
  address: string,
  starkPublicKey: string,
  signAccountHash: PqAccountHashSigner,
): Account =>
  new Account({
    address,
    cairoVersion: "1",
    provider,
    signer: new PqStarknetSigner(starkPublicKey, signAccountHash),
  });

/**
 * The post-quantum public key an account reports on chain (empty before one is
 * set). Recovery compares it with the key the phrase re-derives for the
 * on-chain scheme, and records the account as protected only on a match.
 */
export const readPqPublicKey = async (
  provider: RpcProvider,
  accountAddress: string,
  blockId = "latest",
): Promise<readonly string[]> => {
  const result = await provider.callContract(
    { calldata: [], contractAddress: accountAddress, entrypoint: "get_pq_public_key" },
    blockId,
  );
  const length = Number(BigInt(result[0] ?? "0x0"));
  const felts = result.slice(1).map((felt) => canonicalFelt(felt));
  if (felts.length !== length || felts.some((felt) => felt === null)) {
    throw new WalletError("Account returned a malformed post-quantum key");
  }
  return felts as string[];
};

/**
 * One consistent observation of an account's protection: its class, scheme,
 * mode and (when protected) key, all read at ONE accepted block, so a
 * settlement or reconcile never records a key next to another block's mode or
 * scheme. Re-pins when a load-balanced node does not know the block yet
 * ({@link withPinnedBlock}). "Undeployed" only on a positive contract-not-found
 * at that block; every other failure propagates.
 */
export const readPqObservation = (
  provider: RpcProvider,
  accountAddress: string,
  pqClassHash: string,
): Promise<{ readonly key: readonly string[]; readonly state: PqOnChainState }> =>
  withPinnedBlock(provider, async ({ blockHash }) => {
    const state = await readPqOnChainState(provider, accountAddress, pqClassHash, blockHash);
    const key =
      state.status === "protected"
        ? await readPqPublicKey(provider, accountAddress, blockHash)
        : [];
    return { key, state };
  });
