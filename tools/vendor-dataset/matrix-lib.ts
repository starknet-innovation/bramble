/**
 * Shared plumbing for the Phase-3 matrix: env seeds, vendor derivations,
 * address shapes, the deployer account, token transfers, and the manifest
 * ledger. Never logs or returns seed words; private keys stay inside account
 * objects. Everything is idempotent-friendly: callers check chain state first.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { Account, constants, ec, hash, RpcProvider, uint256 } from "starknet";
import { envSeed } from "./dataset-env";
import { sepoliaSecret } from "./sepolia-seeds";

export { envSeed };

const { grindKey, getStarkKey } = ec.starkCurve;

// Which chain the dataset scripts act on: BRAMBLE_DATASET_NETWORK=sepolia opts
// in to the Sepolia set (issue 821); unset means mainnet, anything else throws.
const NETWORK_ENV = process.env["BRAMBLE_DATASET_NETWORK"] ?? "mainnet";
if (NETWORK_ENV !== "mainnet" && NETWORK_ENV !== "sepolia") {
  throw new Error(`BRAMBLE_DATASET_NETWORK must be mainnet or sepolia, not ${NETWORK_ENV}`);
}
export const NETWORK: "mainnet" | "sepolia" = NETWORK_ENV;

export const NODE = `https://${NETWORK}.nodes.starknet.org/rpc/v0_10`;
export const CHAIN_ID =
  NETWORK === "sepolia" ? constants.StarknetChainId.SN_SEPOLIA : constants.StarknetChainId.SN_MAIN;
// The committed dataset ledger, read and rewritten in place by the matrix
// stages: one JSON file per fixture group (the id before its first "/"), so
// each stays under the repository's 500-line file cap as the matrix grows.
const MANIFEST_DIR = resolve(import.meta.dir, "manifest", NETWORK);

export const CLASSES = {
  argent040: "0x036078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f",
  argent031: "0x029927c8af6bccf3f6fda035981e765a7bdbf18a2dc0d630494f8758aa908e2b",
  argent030: "0x01a736d6ed154502257f02b1ccdf4d9d1089f80811cd6acad48e6b6a9d1f2003",
  xverse040: "0x0663fc01a0dbe1bacc4cd2a4c856eb9784b255a20988aa33d4d52b6fc20bd024",
  braavosDeploy: "0x03d16c7a9a60b0593bd202f660a28c5d76e0403601d9ccc7e4fa253b6a70c201",
  // The implementation the current Braavos app deploys behind braavosDeploy.
  braavosImpl: "0x03957f9f5a1cbfe918cedc2015c85200ca51a5f7506ecb6de98a5207b759bf8a",
  braavosBase: "0x013bfe114fb1cf405bfc3a7f8dbe2d91db146c17521d40dcf57e16d6b59fa8e6",
  multisig020: "0x07aeca3456816e3b833506d7cc5c1313d371fbdb0ae95ee70af72a4ddbf42594",
  // Newer vendor releases outside Bramble's class table (Krusty 0.12.0's
  // registry), declared on Sepolia: TA-62 upgrades to the first, TA-61 deploys
  // behind the second. Braavos 1.2.0 is braavosImpl above.
  argent050: "0x073414441639dcd11d1846f287650a00c60c416b9d3ba45d31c651672125b2c2",
  braavosImpl110: "0x02c8c7e6fbcfb3e8e15a46648e8914c6aa1fc506fc1e7fb3d1e19630716174bc",
  oz300: "0x01d1777db36cdd06dd62cfde77b1b6ae06412af95d57a13dc40ac77b8a702381",
  // What `sncast account create --type oz` (0.59.0) picks: the older
  // OpenZeppelin class starknet-devnet also predeploys (TA-07, TX-10).
  ozSncast: "0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564",
} as const;

// The Universal Deployer Contract, at the same address on mainnet and Sepolia.
export const UDC = "0x041a78e741e5af2fec34b695679bc6891742439f7afb8484ecd7766661ad02bf";

export const TOKENS = {
  STRK: {
    address: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
    decimals: 18,
  },
  ETH: {
    address: "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7",
    decimals: 18,
  },
  // Circle-native USDC (what users hold since the bridged->native migration),
  // NOT the legacy StarkGate-bridged token (0x053c9125… mainnet, 0x053b40a6…
  // Sepolia).
  USDC: {
    address:
      NETWORK === "sepolia"
        ? "0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343"
        : "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb",
    decimals: 6,
  },
} as const;

export const provider = new RpcProvider({ nodeUrl: NODE });

type Keypair = { readonly priv: string; readonly pub: string };

/** Ready/Argent X: ETH key at m/44'/60'/0'/0/0 seeds the stark tree. */
export function readyKeypair(mnemonic: string, index: number): Keypair {
  const eth = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive("m/44'/60'/0'/0/0");
  if (!eth.privateKey) throw new Error("derivation failed");
  const node = HDKey.fromMasterSeed(eth.privateKey).derive(`m/44'/9004'/0'/0/${index}`);
  if (!node.privateKey) throw new Error("derivation failed");
  const priv = `0x${grindKey(node.privateKey)}`;
  return { priv, pub: getStarkKey(priv) };
}

/** Braavos: BIP-39 seed directly, address axis. */
// Ledger Starknet app paths (EIP-2645), as in wallet-model's ledger-path.ts:
// Bramble's LedgerW ladder steps the account, Ready's argentx ladder the index.
const LEDGER_PATHS = {
  ledgerw: (i: number) => `m/2645'/1195502025'/734980059'/0'/${i}'/0`,
  argentx: (i: number) => `m/2645'/1195502025'/1148870696'/0'/0'/${i}`,
} as const;

/** The stark keypair a Ledger holding `mnemonic` reports at `scheme` index `index`. */
export function ledgerKeypair(
  mnemonic: string,
  scheme: keyof typeof LEDGER_PATHS,
  index: number,
): Keypair {
  const node = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    LEDGER_PATHS[scheme](index),
  );
  if (!node.privateKey) throw new Error("derivation failed");
  const priv = `0x${grindKey(node.privateKey)}`;
  return { priv, pub: getStarkKey(priv) };
}

export function braavosKeypair(mnemonic: string, index: number): Keypair {
  const node = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    `m/44'/9004'/0'/0/${index}`,
  );
  if (!node.privateKey) throw new Error("derivation failed");
  const priv = `0x${grindKey(node.privateKey)}`;
  return { priv, pub: getStarkKey(priv) };
}

/**
 * A standalone key derived from `mnemonic` on a path no vendor ladder or scan
 * walks (the BIP-44 change branch, 1), for accounts that must import by key
 * only and never surface in a phrase scan (S-TXN's TX-09, TX-10).
 */
export function offLadderKeypair(mnemonic: string, index: number): Keypair {
  const node = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    `m/44'/9004'/0'/1/${index}`,
  );
  if (!node.privateKey) throw new Error("derivation failed");
  const priv = `0x${grindKey(node.privateKey)}`;
  return { priv, pub: getStarkKey(priv) };
}

/** Bramble (Krusty semantics): BIP-39 seed directly, account axis. */
export function brambleKeypair(mnemonic: string, account: number): Keypair {
  const node = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    `m/44'/9004'/${account}'/0/0`,
  );
  if (!node.privateKey) throw new Error("derivation failed");
  const priv = `0x${grindKey(node.privateKey)}`;
  return { priv, pub: getStarkKey(priv) };
}

export const argentConstructor = (pub: string, cls: string): string[] =>
  cls === CLASSES.argent040 || cls === CLASSES.xverse040 ? ["0x0", pub, "0x1"] : [pub, "0x0"];

/** Argent-family address at salt = pubkey, the shape Ready and Xverse self-deploy. */
export const argentAddress = (pub: string, cls: string): string =>
  `0x${BigInt(hash.calculateContractAddressFromHash(pub, cls, argentConstructor(pub, cls), 0)).toString(16)}`;

/**
 * The account that funds and deploys fixtures: an OZ 3.0.0 account at
 * m/44'/9004'/0'/0/0. On mainnet it is the original deployer (its own seed,
 * salt = pubkey). On Sepolia it is TA-01 on the S-BRM seed with salt
 * 0, the shape Bramble's own OZ import finds, so the bank imports as TA-01.
 */
export function deployerKeys(): Keypair & { readonly salt: string; readonly address: string } {
  const sepolia = NETWORK === "sepolia";
  const { priv, pub } = brambleKeypair(
    sepolia ? sepoliaSecret("S-BRM") : envSeed("BRAMBLE_DATASET_SEED_DEPLOYER"),
    0,
  );
  const salt = sepolia ? "0x0" : pub;
  const address = `0x${BigInt(hash.calculateContractAddressFromHash(salt, CLASSES.oz300, [pub], 0)).toString(16)}`;
  return { priv, pub, salt, address };
}

export function deployerAccount(): Account {
  const { priv, address } = deployerKeys();
  return new Account({ provider, address, signer: priv, cairoVersion: "1" });
}

export async function tokenBalance(
  token: keyof typeof TOKENS,
  holder: string,
  block: "latest" | "pre_confirmed" = "latest",
): Promise<bigint> {
  const res = await provider.callContract(
    { contractAddress: TOKENS[token].address, entrypoint: "balanceOf", calldata: [holder] },
    block,
  );
  const [low, high] = res;
  if (low === undefined || high === undefined)
    throw new Error(`balanceOf returned ${res.length} felts`);
  return uint256.uint256ToBN({ low, high });
}

/**
 * The class deployed at `address`, or null when the node says no contract is
 * there. Any other failure (a rate limit, a node error page) is raised: read
 * as "not deployed", it would send a fixture to fund or deploy again.
 */
export async function classAt(address: string): Promise<string | null> {
  return provider.getClassHashAt(address).catch((error: unknown) => {
    const code = (error as { baseError?: { code?: unknown } }).baseError?.code;
    if (code === 20 || /contract not found/i.test(String(error))) return null;
    throw error;
  });
}

export async function transfer(
  from: Account,
  token: keyof typeof TOKENS,
  to: string,
  amount: bigint,
  nonce?: bigint,
): Promise<string> {
  const u = uint256.bnToUint256(amount);
  const { transaction_hash } = await from.execute(
    {
      contractAddress: TOKENS[token].address,
      entrypoint: "transfer",
      calldata: [to, u.low, u.high],
    },
    nonce === undefined ? undefined : { nonce },
  );
  await provider.waitForTransaction(transaction_hash);
  return transaction_hash;
}

export type ManifestEntry = {
  readonly id: string;
  readonly seed: string; // seed-file variable name, never words
  readonly vendorDerivation:
    | "ready-double"
    | "braavos-direct"
    | "bramble-account"
    | "ledgerw"
    | "ledger-argentx"
    | "key"
    | "multisig";
  readonly index: number;
  readonly address: string;
  readonly pubkey: string;
  readonly classAtDeploy: string | null;
  readonly expected: string;
  readonly detectability: "D1" | "D2" | "D3" | "D4" | "D5";
  readonly backedBy: "none" | "vendor-backend" | "simulated";
  state: Record<string, unknown>;
  log: string[];
};

/** Every fixture across the per-group manifest files, keyed by id. */
export function loadManifest(): Record<string, ManifestEntry> {
  const manifest: Record<string, ManifestEntry> = {};
  if (!existsSync(MANIFEST_DIR)) return manifest;
  for (const file of readdirSync(MANIFEST_DIR).sort()) {
    if (!file.endsWith(".json")) continue;
    Object.assign(manifest, JSON.parse(readFileSync(join(MANIFEST_DIR, file), "utf8")));
  }
  return manifest;
}

/**
 * Rewrites the per-group manifest files from `m`. Output is plain
 * JSON.stringify; run `bun run format` afterwards so Biome's layout is kept.
 */
export function saveManifest(m: Record<string, ManifestEntry>): void {
  const groups = new Map<string, Record<string, ManifestEntry>>();
  for (const [id, entry] of Object.entries(m)) {
    const group = id.split("/")[0] ?? id;
    groups.set(group, { ...groups.get(group), [id]: entry });
  }
  mkdirSync(MANIFEST_DIR, { recursive: true });
  for (const [group, entries] of groups) {
    writeFileSync(
      join(MANIFEST_DIR, `${group}.json`),
      `${JSON.stringify(entries, null, 2)}
`,
    );
  }
}

/** What a fixture step settles: the entry's new state, and its address when only the step can learn it. */
export type FixtureOutcome = {
  readonly address?: string;
  readonly state: ManifestEntry["state"];
};

/**
 * Runs one fixture step and returns the updated entry; never throws. On
 * success the entry takes the step's outcome (minus any earlier `error`); on
 * failure the error is appended to the log and recorded in the state, so a
 * re-run resumes from the chain state rather than from this process.
 */
export async function runFixture(
  entry: ManifestEntry,
  step: (entry: ManifestEntry) => Promise<FixtureOutcome>,
): Promise<ManifestEntry> {
  console.log(`\n== ${entry.id} → ${entry.address.slice(0, 10)}…`);
  try {
    const outcome = await step(entry);
    const state = Object.fromEntries(
      Object.entries(outcome.state).filter(([key]) => key !== "error"),
    );
    return { ...entry, address: outcome.address ?? entry.address, state };
  } catch (error) {
    const message = String(error).slice(0, 200);
    console.log(`   FAILED: ${String(error).slice(0, 160)}`);
    return {
      ...entry,
      log: [...entry.log, `ERROR: ${message}`],
      state: { ...entry.state, error: message },
    };
  }
}
