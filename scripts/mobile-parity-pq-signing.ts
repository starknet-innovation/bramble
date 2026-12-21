/**
 * Post-quantum account signing (wallet-core P18), from the extension's own code, for the mobile
 * core's port (`accounts::pq::account_signature`, `fees::quote_raised`, the plan's `sign_pq`
 * check). One JSON object per line, by `case`:
 *
 * - `send`: a transfer from the published phrase's account 0 (deployed, upgraded, so its signer is
 *   recorded as `origin: "upgraded"`) through the extension's real send path, `estimateInvokeFee`
 *   then `submitErc20Transfer`, against the canned node of `mobile-transactions-capture.ts`. With
 *   `pq` the vault's `signAccountHash` signs (Krusty, composed by `composePqAccountSignature`) and
 *   the bounds carry `withPqValidationGas`; without it (`starkOnly`) the account signs `[r, s]`.
 *   `estimate` is the node's INVOKE entry, `reviewedFee` what the review showed, `resourceBounds`
 *   and `signature` what `starknet_addInvokeTransaction` carried, over `transactionHash`. The
 *   send builds `pq: { scheme, signAccountHash }` itself rather than going through
 *   `withPostQuantumSigning` and `pq-guard`, so the signing policy's choice and the session-lock
 *   wrapper are not covered here: only the signing and fee path.
 * - `refusal`: the vault's own refusals. `record` is `recordPqSigner` with a key the phrase does not
 *   derive at the account's index (refused, nothing written). `sign` is `signAccountHash` after the
 *   stored record was replaced underneath the vault with that key: the extension does not compare
 *   the recorded key at signing time, so it signs with the derived key; `verifiesUnderRecorded` and
 *   `verifiesUnderDerived` are Krusty's `verifyPqHash` over the result.
 *
 * Only the repository's published test phrase signs, against a local canned node: nothing reaches a
 * network. `bun run mobile:parity` writes it; `bun run check` fails on drift.
 */

import { createKrustyKms } from "@bramble/kms-krusty/adapter";
import { estimateInvokeFee, submitErc20Transfer } from "@bramble/starknet/rpc";
import { createMemoryStore } from "@bramble/store/kv";
import { deriveAccount } from "@bramble/vault/accounts";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import { createWalletVaultService } from "@bramble/vault/service";
import type { DerivedAccountRef } from "@bramble/wallet-model/accounts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import {
  PQ_MODE_HYBRID,
  PQ_MODE_PQ_ONLY,
  PQ_SCHEME_FALCON,
  PQ_SCHEME_SLH_DSA,
  type PqMode,
  type PqScheme,
  pqAccountClassHash,
} from "@bramble/wallet-model/post-quantum";
import {
  type CapturedExchange,
  INVOKE_ESTIMATE,
  type MobileNetworkId,
  PLACEHOLDER_URLS,
  providerFactory,
  type Recorder,
  STRK,
  TRANSACTION_AMOUNT,
  TRANSACTION_MNEMONIC,
} from "./mobile-transactions-capture";

/** Repository-relative path of the committed fixture the Rust tests read. */
export const PQ_SIGNING_PARITY_FIXTURE_PATH =
  "mobile/core/tests/fixtures/extension-pq-signing.jsonl";

const VAULT_PASSPHRASE = "parity-pq-vault-passphrase";
/** Where the transfers go: an arbitrary public address, never derived from the phrase. */
const RECIPIENT = "0x123";

type Krusty = Record<string, unknown> & {
  readonly verifyPqHash: (
    scheme: number,
    publicKey: string[],
    hash: string,
    signature: string[],
  ) => boolean;
};

const krusty = async () => {
  const module = (await import("@starknetfoundation/krusty-kms-wasm")) as unknown as Krusty;
  return { kms: createKrustyKms(module), module };
};

type Kms = Awaited<ReturnType<typeof krusty>>["kms"];

/** A fresh vault holding the phrase's OpenZeppelin account 0 on `networkId`. */
const vaultWith = async (kms: Kms, networkId: MobileNetworkId) => {
  const encryptedStore = createEncryptedStore(createMemoryStore(), "bramble:vault");
  const service = createWalletVaultService({
    encryptedStore,
    kms,
    migrationStore: createEncryptedStore(createMemoryStore(), "bramble:migration"),
  });
  const account = (await service.createAccount({
    accountContractType: "openzeppelin",
    mnemonic: TRANSACTION_MNEMONIC,
    networkId,
    vaultPassphrase: VAULT_PASSPHRASE,
  })) as DerivedAccountRef;
  return { account, encryptedStore, service };
};

type SendSpec = {
  readonly name: string;
  readonly networkId: MobileNetworkId;
  readonly pq: { readonly mode: PqMode; readonly scheme: PqScheme } | null;
};

const SENDS: readonly SendSpec[] = [
  { name: "stark-only, Sepolia", networkId: "SN_SEPOLIA", pq: null },
  { name: "stark-only, Mainnet", networkId: "SN_MAIN", pq: null },
  {
    name: "SLH-DSA hybrid, Sepolia",
    networkId: "SN_SEPOLIA",
    pq: { mode: PQ_MODE_HYBRID, scheme: PQ_SCHEME_SLH_DSA },
  },
  {
    name: "SLH-DSA post-quantum-only, Sepolia",
    networkId: "SN_SEPOLIA",
    pq: { mode: PQ_MODE_PQ_ONLY, scheme: PQ_SCHEME_SLH_DSA },
  },
  {
    name: "SLH-DSA post-quantum-only, Mainnet",
    networkId: "SN_MAIN",
    pq: { mode: PQ_MODE_PQ_ONLY, scheme: PQ_SCHEME_SLH_DSA },
  },
  {
    name: "Falcon-512 hybrid, Mainnet",
    networkId: "SN_MAIN",
    pq: { mode: PQ_MODE_HYBRID, scheme: PQ_SCHEME_FALCON },
  },
  {
    name: "Falcon-512 post-quantum-only, Sepolia (legacy floor)",
    networkId: "SN_SEPOLIA",
    pq: { mode: PQ_MODE_PQ_ONLY, scheme: PQ_SCHEME_FALCON },
  },
];

const invokeOf = (exchanges: readonly CapturedExchange[]) => {
  const write = exchanges.find((exchange) => exchange.method === "starknet_addInvokeTransaction");
  const params = write?.params as { readonly invoke_transaction?: Record<string, unknown> } | null;
  const invoke = params?.invoke_transaction;
  if (!invoke) throw new Error("the send wrote no invoke");
  return invoke;
};

const captureSend = async (kms: Kms, spec: SendSpec) => {
  const { account, service } = await vaultWith(kms, spec.networkId);
  const derived = await deriveAccount(kms, {
    accountContractType: "openzeppelin",
    accountIndex: 0,
    mnemonic: TRANSACTION_MNEMONIC,
    networkId: spec.networkId,
  });
  const publicKey =
    spec.pq === null
      ? null
      : await kms.derivePqPublicKey?.(TRANSACTION_MNEMONIC, spec.pq.scheme, 0);
  if (spec.pq !== null) {
    if (!publicKey) throw new Error("this Krusty has no post-quantum signer");
    const signer = { ...spec.pq, origin: "upgraded" as const, publicKey };
    const recorded = await service.recordPqSigner({
      accountId: account.id,
      signer,
      vaultPassphrase: VAULT_PASSPHRASE,
    });
    if (!recorded) throw new Error("the vault did not record the signer");
  }
  // The chain runs the post-quantum class once protection is on; the class only decides that the
  // account is deployed (`isCompatibleAccountDeployed`), never the floor.
  const classHash =
    spec.pq === null ? account.classHash : (pqAccountClassHash(spec.networkId) as string);
  const recorder: Recorder = {
    events: new Set(),
    exchanges: [],
    signatures: [],
    state: { deployed: true, nonce: "0x5" },
  };
  const chainId = STARKNET_NETWORKS[spec.networkId].chainId;
  const makeProvider = providerFactory(recorder, { address: account.address, classHash }, chainId);
  const hashes: string[] = [];
  const signHash = async (hash: string) => {
    hashes.push(hash);
    const signature = await kms.signStarkHash(derived.privateKey, hash);
    // `reply` answers a write with the last signed hash.
    recorder.signatures.push({ hash, r: signature.r, s: signature.s });
    return signature;
  };
  const pq =
    spec.pq === null
      ? undefined
      : {
          scheme: spec.pq.scheme,
          signAccountHash: async (messageHash: string) => {
            hashes.push(messageHash);
            recorder.signatures.push({ hash: messageHash, r: "0x0", s: "0x0" });
            return service.signAccountHash({
              accountId: account.id,
              messageHash,
              vaultPassphrase: VAULT_PASSPHRASE,
            });
          },
        };
  const token = STRK(spec.networkId);
  const call = {
    calldata: [RECIPIENT, "1500000000000000000", "0"],
    contractAddress: token.address,
    entrypoint: "transfer",
  };
  const base = { account, rpcUrls: PLACEHOLDER_URLS, signHash, ...(pq ? { pq } : {}) };
  const reviewedFee = await estimateInvokeFee({ ...base, calls: [call] }, makeProvider);
  recorder.exchanges.splice(0);
  await submitErc20Transfer(
    { ...base, amount: TRANSACTION_AMOUNT, recipient: RECIPIENT, reviewedFee, token },
    makeProvider,
  );
  const invoke = invokeOf(recorder.exchanges);
  const signature = invoke["signature"] as readonly string[];
  return {
    case: "send",
    name: spec.name,
    networkId: spec.networkId,
    ...(spec.pq ? { mode: spec.pq.mode, scheme: spec.pq.scheme, publicKey } : {}),
    accountIndex: 0,
    address: account.address,
    starkPublicKey: account.publicKeyX,
    estimate: INVOKE_ESTIMATE,
    reviewedFee,
    resourceBounds: invoke["resource_bounds"],
    transactionHash: hashes.at(-1),
    signatureLength: signature.length,
    signature,
  };
};

const captureRefusals = async (kms: Kms, module: Krusty) => {
  const { account, encryptedStore, service } = await vaultWith(kms, "SN_SEPOLIA");
  const scheme = PQ_SCHEME_SLH_DSA;
  const derivedKey = await kms.derivePqPublicKey?.(TRANSACTION_MNEMONIC, scheme, 0);
  // Index 1's key: a real key of the phrase, but not this account's.
  const otherKey = await kms.derivePqPublicKey?.(TRANSACTION_MNEMONIC, scheme, 1);
  if (!derivedKey || !otherKey) throw new Error("this Krusty has no post-quantum signer");
  const signer = { mode: PQ_MODE_HYBRID, origin: "upgraded", publicKey: otherKey, scheme } as const;
  const refusal = await service
    .recordPqSigner({ accountId: account.id, signer, vaultPassphrase: VAULT_PASSPHRASE })
    .then(
      () => null,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  const after = await service.readVault(VAULT_PASSPHRASE);
  const recordLine = {
    case: "refusal",
    name: "record",
    networkId: account.networkId,
    accountIndex: 0,
    signer,
    refusal,
    recorded: after.pqSigners?.[account.id] ?? null,
  };
  // What a record the vault would never write itself does at signing time.
  await encryptedStore.write(
    { ...after, pqSigners: { ...after.pqSigners, [account.id]: signer } },
    VAULT_PASSPHRASE,
  );
  const messageHash = "0x3f2d1b0a99887766554433221100ffeeddccbbaa99887766554433221100abc";
  const signature = await service.signAccountHash({
    accountId: account.id,
    messageHash,
    vaultPassphrase: VAULT_PASSPHRASE,
  });
  const pqPart = [...signature.slice(4)];
  return [
    recordLine,
    {
      case: "refusal",
      name: "sign",
      networkId: account.networkId,
      accountIndex: 0,
      signer,
      messageHash,
      signature,
      verifiesUnderRecorded: module.verifyPqHash(scheme, [...otherKey], messageHash, pqPart),
      verifiesUnderDerived: module.verifyPqHash(scheme, [...derivedKey], messageHash, pqPart),
    },
  ];
};

/** The fixture's text, one JSON object per line; deterministic for one Krusty build. */
export const renderPqSigningParity = async (): Promise<string> => {
  const { kms, module } = await krusty();
  const lines: unknown[] = [];
  for (const spec of SENDS) lines.push(await captureSend(kms, spec));
  lines.push(...(await captureRefusals(kms, module)));
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
};
