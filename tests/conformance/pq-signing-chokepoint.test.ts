/**
 * No path signs a protected account Stark-only (issue 1140).
 *
 * Three layers, each enumerated rather than sampled, so a new lane is covered
 * or fails here:
 *
 * 1. The vault: every software Stark signature in the extension reaches the
 *    vault's `signHash` through exactly one call site, and the vault refuses
 *    a bare `[r, s]` for an account with a recorded signer or a pending
 *    turn-on.
 * 2. The runtime RPC: every method of the production runtime RPC, called with
 *    a signing input for a protected account, either carries the account's
 *    post-quantum signer or is refused; for an account turning on, every one
 *    is refused. None ever invokes the Stark signer.
 * 3. The inventory: every module that creates a Stark signer is listed with
 *    why it is safe, so a new caller is reviewed before it ships.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  PQ_LANE_UNAVAILABLE,
  PQ_SIGNING_METHODS,
  type PqSigningDeps,
  withPostQuantumSigning,
} from "../../apps/extension/src/background/accounts/post-quantum-signing";
import { createPqActivationLocks } from "../../apps/extension/src/background/accounts/pq-activation-lock";
import { PQ_TURNING_ON } from "../../apps/extension/src/background/accounts/pq-guard";
import {
  defaultRuntimeRpc,
  type RuntimeRpc,
} from "../../apps/extension/src/background/runtime/runtime-rpc";

const ROOT = join(import.meta.dir, "../..");
const SOURCE = join(ROOT, "apps/extension/src");
const PASS = "correct horse battery staple";
const ID = "SN_SEPOLIA:0x1";
const SIGNER = { mode: 1, origin: "upgraded", publicKey: ["0x1", "0x2"], scheme: 1 } as const;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });

const files = sourceFiles(SOURCE).map((path) => ({
  path: relative(ROOT, path),
  text: readFileSync(path, "utf8"),
}));

describe("1. the vault is the only software Stark signer", () => {
  test("exactly one module asks the vault for a Stark signature", () => {
    const callers = files
      .filter(({ text }) => /wallet\.signHash\(/.test(text))
      .map(({ path }) => path);
    expect(callers).toEqual(["apps/extension/src/background/ledger/account-hash-signer.ts"]);
  });
  // The vault's refusal itself is pinned in
  // packages/platform/vault/tests/service/vault-service-pq.test.ts
  // ("a bare Stark signature is refused for an account turning on or protected").
});

const signingInput = () => ({
  account: {
    accountContractType: "openzeppelin",
    address: "0x1",
    classHash: "0x5678",
    derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" },
    id: ID,
    networkId: "SN_SEPOLIA",
  },
  calls: [],
  rpcUrls: [],
  signHash: async () => {
    throw new Error("Stark signer reached");
  },
});

const deps = (state: Record<string, unknown>): PqSigningDeps =>
  ({
    chain: async () => ({ key: [], state: { status: "unprotected" } }),
    locks: createPqActivationLocks(),
    now: () => 1,
    preferencesStore: { read: async () => ({}) },
    runtimeRpc: { getTransactionStatuses: async () => ({}) },
    wallet: {
      readPqState: async () => state,
      signAccountHash: async () => ["1", "1", "0xr", "0xs"],
    },
  }) as unknown as PqSigningDeps;

// Every production method, replaced by a recorder that signs with whatever
// Stark signer it was handed, exactly as the real seam would.
const recordingRpc = (seen: Map<string, Record<string, unknown>>) =>
  Object.fromEntries(
    Object.keys(defaultRuntimeRpc)
      .filter((name) => typeof defaultRuntimeRpc[name as keyof RuntimeRpc] === "function")
      .map((name) => [
        name,
        async (input: Record<string, unknown>) => {
          // The policy's own reads (a pending turn-on's status) are not lanes.
          if (input["account"] === undefined) return {};
          seen.set(name, input);
          if (!input["pq"]) await (input["signHash"] as (hash: string) => Promise<unknown>)("0x1");
          return {};
        },
      ]),
  ) as unknown as RuntimeRpc;

const session = { generation: () => 1, isUnlocked: () => true, peekPassphrase: () => PASS };
const methods = Object.keys(defaultRuntimeRpc).filter(
  (name) => typeof defaultRuntimeRpc[name as keyof RuntimeRpc] === "function",
);

describe("2. every runtime RPC method, for a protected account", () => {
  test("the production RPC has signing methods to check", () => {
    for (const name of PQ_SIGNING_METHODS) expect(methods).toContain(name);
  });

  for (const name of methods) {
    test(`${name}: post-quantum signer, or refused; never Stark-only`, async () => {
      const seen = new Map<string, Record<string, unknown>>();
      const rpc = withPostQuantumSigning(recordingRpc(seen), deps({ signer: SIGNER }), session);
      const call = (rpc as unknown as Record<string, (input: unknown) => Promise<unknown>>)[name];
      if (PQ_SIGNING_METHODS.has(name)) {
        await call?.(signingInput());
        expect((seen.get(name)?.["pq"] as { scheme: number } | undefined)?.scheme).toBe(1);
      } else {
        await expect(call?.(signingInput())).rejects.toThrow(PQ_LANE_UNAVAILABLE);
        expect(seen.has(name)).toBe(false);
      }
    });

    test(`${name}: refused while a turn-on is pending`, async () => {
      const seen = new Map<string, Record<string, unknown>>();
      const pending = { mode: 1, publicKey: ["0x1"], scheme: 1, since: 0, transactionHash: "0x7" };
      const rpc = withPostQuantumSigning(recordingRpc(seen), deps({ pending }), session);
      const call = (rpc as unknown as Record<string, (input: unknown) => Promise<unknown>>)[name];
      await expect(call?.(signingInput())).rejects.toThrow(PQ_TURNING_ON);
      expect(seen.has(name)).toBe(false);
    });
  }
});

/**
 * Every module that creates a Stark signer for an account. Each reaches the
 * chain through the wrapped runtime RPC (layer 2) or signs directly, where
 * the vault refuses a protected account (layer 1). A new entry needs a
 * reason, and a reviewer.
 */
const STARK_SIGNER_CREATORS: Record<string, string> = {
  "accounts/account-recovery.ts": "Argent/Braavos recovery; never an own protectable account",
  "accounts/deploy-account-ops.ts": "deploys through the wrapped runtime RPC (refused for pq)",
  "accounts/quantum-ops.ts": "the turn-on, which holds the account's activation lock",
  "accounts/transfer-ops.ts":
    "Send through the wrapped submitErc20Transfer; gasless via protectedAccountSigner",
  "accounts/wallet-ops.ts": "defines signerForContext",
  "multisig/multisig-deploy-ops.ts":
    "multisig co-signer key; the vault refuses a protected account",
  "multisig/multisig-strk20-actions.ts":
    "multisig co-signer key; the vault refuses a protected account",
  "multisig/multisig-strk20-prove.ts":
    "multisig co-signer key; the vault refuses a protected account",
  "multisig/multisig-strk20-relay.ts":
    "multisig co-signer key; the vault refuses a protected account",
  "multisig/multisig-strk20-session.ts":
    "multisig co-signer key; the vault refuses a protected account",
  "multisig/multisig-tx-ops.ts": "multisig co-signer key; the vault refuses a protected account",
  "portfolio/allowance-ops.ts": "revokes through the wrapped submitInvokeTransaction",
  "portfolio/nft-ops.ts": "estimates through the wrapped estimateInvokeFee",
  "portfolio/nft-transfer-submit.ts": "submits through the wrapped submitInvokeTransaction",
  "privacy/strk20-account-context.ts":
    "STRK20 pool signatures; the vault refuses a protected account",
  "provider/multisig-dapp-invoke.ts":
    "multisig co-signer key; the vault refuses a protected account",
  "provider/multisig-dapp-sign.ts": "multisig co-signer key; the vault refuses a protected account",
  "provider/provider-ops.ts":
    "dapp invokes through the wrapped RPC; typed data via protectedAccountSigner",
  "staking/staking-action.ts": "submits through the wrapped submitInvokeTransaction",
  "transactions/chain-ops.ts": "SNIP-12/SNIP-9 via protectedAccountSigner, else the vault refuses",
  "transactions/declare-ops.ts": "declares through the wrapped runtime RPC (refused for pq)",
  "transactions/swap-ops.ts": "swaps through the wrapped submitInvokeTransaction",
};

describe("3. every Stark signer creator is reviewed", () => {
  test("the inventory matches the source", () => {
    const creators = files
      .filter(({ text }) => /signerForContext\(|accountHashSigner\(/.test(text))
      .map(({ path }) => relative("apps/extension/src/background", path))
      .filter((path) => path !== "ledger/account-hash-signer.ts")
      .sort();
    expect(creators).toEqual(Object.keys(STARK_SIGNER_CREATORS).sort());
  });
});
