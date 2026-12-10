/**
 * Turning quantum protection on (issue 1140): the turn-on is recorded as
 * pending in the vault before it is sent, and from then until the chain
 * settles it the account signs nothing (Stark-only or otherwise). Confirmed,
 * the signer is recorded; reverted, the account is unprotected again; refused
 * for certain, nothing is pending. A pending record that cannot be written
 * aborts the send.
 */
import { describe, expect, test } from "bun:test";
import { WalletError } from "@bramble/core/errors";
import { createPreferencesStore } from "@bramble/settings/preferences";
import { argentSignerGuid } from "@bramble/starknet/account-contracts";
import { IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import type { InvokeInput } from "@bramble/starknet/rpc-submit";
import { createMemoryStore } from "@bramble/store/kv";
import { fakePqKms } from "@bramble/testkit/fake-kms";
import { memoryActivityLog } from "@bramble/transactions/activity";
import { createEncryptedStore } from "@bramble/vault/encrypted-store";
import type { KmsPort } from "@bramble/vault/kms-port";
import { createWalletVaultService } from "@bramble/vault/service";
import {
  PQ_TURNING_ON,
  signingPolicy,
} from "../../../apps/extension/src/background/accounts/pq-guard";
import {
  handleQuantumOps,
  type QuantumOpsDeps,
} from "../../../apps/extension/src/background/accounts/quantum-ops";
import { createQuantumPreparations } from "../../../apps/extension/src/background/accounts/quantum-preparations";
import { createWalletReader } from "../../../apps/extension/src/background/accounts/wallet-reader";
import { createUnlockSession } from "../../../apps/extension/src/background/runtime/session";

const PASS = "correct horse battery staple";
const MNEMONIC = "habit hope tip crystal because grunt nation idea electric witness alert like";
const TX = "0x7777";
const FEE = { overallFee: "1000", unit: "FRI" } as const;

const kms: KmsPort = {
  ...fakePqKms(),
  deriveStarknetKeypair: async (_mnemonic, _addressIndex, accountIndex) => ({
    privateKey: `0x${(0x123456 + accountIndex).toString(16)}`,
    publicKeyX: `0x${(0xabc0 + accountIndex).toString(16)}`,
    publicKeyY: "0xdef",
  }),
};

type Outcome =
  | "accepted"
  | "crash-after-sign"
  | "crash-before-sign"
  | "indeterminate"
  | "node-nonce"
  | "node-refused"
  | "refused";

// What starknet.js throws for a JSON-RPC error answer: the node did reply.
const nodeAnswer = (code: number) =>
  Object.assign(new Error("raw node text 0xdead"), { baseError: { code, data: "x" } });

const setup = async (
  outcome: Outcome = "accepted",
  networkId: "SN_MAIN" | "SN_SEPOLIA" = "SN_SEPOLIA",
) => {
  const service = createWalletVaultService({
    encryptedStore: createEncryptedStore(createMemoryStore(), "bramble:vault"),
    kms,
    migrationStore: createEncryptedStore(createMemoryStore(), "bramble:migration"),
  });
  const account = await service.createAccount({
    accountContractType: "openzeppelin",
    mnemonic: MNEMONIC,
    networkId,
    vaultPassphrase: PASS,
  });
  const wallet = createWalletReader(Promise.resolve(service));
  const preferencesStore = createPreferencesStore({ store: createMemoryStore() });
  await preferencesStore.setActiveNetwork(networkId);
  const session = createUnlockSession();
  session.unlock(PASS);
  const sent: string[] = [];
  const world = { chainKey: [] as readonly string[], protectedOnChain: false, txStatus: "pending" };
  const runtimeRpc = {
    estimateInvokeFee: async () => FEE,
    getDeploymentStatus: async () => true,
    getTransactionStatuses: async () => ({ [TX]: { status: world.txStatus } }),
    submitInvokeTransaction: async (input: InvokeInput) => {
      if (outcome === "crash-before-sign") throw new TypeError("internal: x is undefined");
      await input.onSigned?.({ nonce: "0x1", senderAddress: account.address, transactionHash: TX });
      if (outcome === "crash-after-sign") throw new TypeError("internal: y is undefined");
      sent.push(TX);
      if (outcome === "indeterminate") throw new IndeterminateRpcWriteError("no reply");
      if (outcome === "refused") throw new WalletError("nonce too old");
      if (outcome === "node-refused") throw nodeAnswer(54);
      if (outcome === "node-nonce") throw nodeAnswer(52);
      return { deploymentTransactionHash: null, transactionHash: TX };
    },
  };
  const quantumChain: QuantumOpsDeps["quantumChain"] = async () =>
    world.protectedOnChain
      ? { key: world.chainKey, state: { mode: 1, scheme: 1, status: "protected" } }
      : { key: [], state: { status: "unprotected" } };
  const deps = {
    activity: memoryActivityLog(),
    now: () => 5_000,
    preferencesStore,
    quantumChain,
    quantumPreparations: createQuantumPreparations(),
    runtimeRpc,
    session,
    wallet,
  } as unknown as QuantumOpsDeps;
  const guard = {
    chain: quantumChain,
    now: () => 6_000,
    preferencesStore,
    runtimeRpc: runtimeRpc as never,
    wallet,
  };
  const turnOn = async () => {
    const prepared = (await handleQuantumOps(deps, "wallet.quantumPrepare", {
      scheme: 1,
      type: "wallet.quantumPrepare",
    })) as { quantumPreparation: { id: string } };
    return handleQuantumOps(deps, "wallet.quantumExecute", {
      preparationId: prepared.quantumPreparation.id,
      type: "wallet.quantumExecute",
    });
  };
  const ourKey = async () =>
    (
      await service.previewPqAccount({
        accountIndex: 0,
        mnemonic: MNEMONIC,
        networkId,
        scheme: 1,
      })
    ).publicKey;
  return { account, deps, guard, ourKey, sent, service, turnOn, wallet, world };
};

describe("turning quantum protection on", () => {
  test("prepares a mainnet Falcon upgrade for fee review", async () => {
    const { deps } = await setup("accepted", "SN_MAIN");
    const result = await handleQuantumOps(deps, "wallet.quantumPrepare", {
      scheme: 2,
      type: "wallet.quantumPrepare",
    });
    expect(result).toHaveProperty("quantumPreparation");
  });
  test("pending before it is sent; nothing signs until the chain settles it", async () => {
    const s = await setup();
    expect(await s.turnOn()).toEqual({ ok: true, transactionHash: TX });
    expect((await s.service.readPqPending(PASS))[s.account.id]?.transactionHash).toBe(TX);
    expect(await signingPolicy(s.guard, s.account, PASS)).toEqual({
      kind: "blocked",
      reason: PQ_TURNING_ON,
    });
    // The vault itself refuses a bare Stark signature while it is pending.
    await expect(
      s.service.signHash({ accountId: s.account.id, messageHash: "0x5", vaultPassphrase: PASS }),
    ).rejects.toThrow("quantum protection");

    s.world.protectedOnChain = true;
    s.world.chainKey = await s.ourKey();
    const policy = await signingPolicy(s.guard, s.account, PASS);
    expect(policy.kind === "pq" && policy.signer.scheme).toBe(1);
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeUndefined();
    expect((await s.service.readPqSigners(PASS))[s.account.id]?.origin).toBe("upgraded");
  });

  test("a reverted turn-on leaves the account unprotected again", async () => {
    const s = await setup();
    await s.turnOn();
    s.world.txStatus = "reverted";
    expect((await signingPolicy(s.guard, s.account, PASS)).kind).toBe("stark");
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeUndefined();
  });

  test("an unknown outcome stays pending; a certain refusal leaves nothing pending", async () => {
    const unknown = await setup("indeterminate");
    expect(await unknown.turnOn()).toMatchObject({ transactionHash: TX });
    expect((await unknown.service.readPqPending(PASS))[unknown.account.id]).toBeDefined();
    const refused = await setup("refused");
    expect(await refused.turnOn()).toHaveProperty("error");
    expect((await refused.service.readPqPending(PASS))[refused.account.id]).toBeUndefined();
  });

  test("a pending record that can't be written aborts the send", async () => {
    const s = await setup();
    const wallet = {
      ...s.wallet,
      markPqPending: async () => {
        throw new Error("disk full");
      },
    };
    const deps = { ...s.deps, wallet } as QuantumOpsDeps;
    const prepared = (await handleQuantumOps(deps, "wallet.quantumPrepare", {
      scheme: 1,
      type: "wallet.quantumPrepare",
    })) as { quantumPreparation: { id: string } };
    const response = await handleQuantumOps(deps, "wallet.quantumExecute", {
      preparationId: prepared.quantumPreparation.id,
      type: "wallet.quantumExecute",
    });
    expect(response).toHaveProperty("error");
    expect(s.sent).toEqual([]);
  });
});

describe("wallet.quantumStatus (review finding 4)", () => {
  const status = (deps: QuantumOpsDeps) =>
    handleQuantumOps(deps, "wallet.quantumStatus", { type: "wallet.quantumStatus" });

  test("on only when the chain's key is the recorded one; a different key is never on", async () => {
    const s = await setup();
    await s.turnOn();
    s.world.protectedOnChain = true;
    s.world.chainKey = await s.ourKey();
    expect(await status(s.deps)).toEqual({ ok: true, quantum: { kind: "on", scheme: 1 } });
    // Same scheme and mode, another key: reconciled through the vault, which
    // refuses it, so the answer is unknown, not on.
    s.world.chainKey = ["0xff", "0xfe"];
    expect(await status(s.deps)).toEqual({ ok: true, quantum: { kind: "unknown" } });
  });

  test("a pending turn-on reads unknown, then off once it reverts", async () => {
    const s = await setup();
    await s.turnOn();
    expect(await status(s.deps)).toEqual({ ok: true, quantum: { kind: "unknown" } });
    s.world.txStatus = "reverted";
    expect(await status(s.deps)).toEqual({ ok: true, quantum: { kind: "off", scheme: 1 } });
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeUndefined();
  });
});

describe("a turn-on the chain never takes must not lock the account", () => {
  test("a node answer that refused it outright leaves nothing pending, with no raw text", async () => {
    const s = await setup("node-refused");
    const response = await s.turnOn();
    expect(response).toEqual({ error: "Couldn't turn on quantum protection. Nothing was sent." });
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeUndefined();
    expect((await signingPolicy(s.guard, s.account, PASS)).kind).toBe("stark");
  });

  test("a nonce answer may mean an earlier attempt landed, so it stays pending", async () => {
    const s = await setup("node-nonce");
    expect(await s.turnOn()).toMatchObject({ transactionHash: TX });
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeDefined();
  });
});

describe("an account whose key co-signs a watched multisig", () => {
  // The watched record's stored signer list is deliberately absent or wrong in
  // these: membership is the live chain list, as multisig signing reads it.
  const watched = { address: "0xaaa", id: "multisig-1", networkId: "SN_SEPOLIA" };
  const withMultisig = async (
    getConfig: () => Promise<{ readonly signerGuids: readonly string[] }>,
    records: readonly unknown[] = [watched],
  ) => {
    const s = await setup();
    const multisigStore = { listMultisigs: async () => records };
    const runtimeRpc = { ...s.deps.runtimeRpc, multisig: { getConfig } };
    return {
      ...s,
      deps: { ...s.deps, multisigStore, runtimeRpc } as unknown as QuantumOpsDeps,
    };
  };
  const prepare = (deps: QuantumOpsDeps) =>
    handleQuantumOps(deps, "wallet.quantumPrepare", { scheme: 1, type: "wallet.quantumPrepare" });
  const REFUSED = { error: "Quantum protection isn't available for this account" };

  test("cannot turn protection on, even with no stored signer list", async () => {
    const own = (await setup()).account.publicKeyX;
    const s = await withMultisig(async () => ({ signerGuids: [argentSignerGuid(own)] }));
    expect(await prepare(s.deps)).toEqual(REFUSED);
  });

  test("cannot turn protection on after a signer was added on chain", async () => {
    const own = (await setup()).account.publicKeyX;
    const s = await withMultisig(
      async () => ({ signerGuids: [argentSignerGuid("0x9999"), argentSignerGuid(own)] }),
      [{ ...watched, currentConfig: { signerPublicKeys: ["0x9999"], threshold: 1 } }],
    );
    expect(await prepare(s.deps)).toEqual(REFUSED);
  });

  test("another key does not block it", async () => {
    const s = await withMultisig(async () => ({ signerGuids: [argentSignerGuid("0x9999")] }));
    expect(await prepare(s.deps)).toHaveProperty("quantumPreparation");
  });

  test("a multisig on another network does not block it", async () => {
    const own = (await setup()).account.publicKeyX;
    const s = await withMultisig(
      async () => ({ signerGuids: [argentSignerGuid(own)] }),
      [{ ...watched, networkId: "SN_MAIN" }],
    );
    expect(await prepare(s.deps)).toHaveProperty("quantumPreparation");
  });

  test("a multisig that cannot be read refuses (fail closed)", async () => {
    const s = await withMultisig(async () => {
      throw new Error("rpc down");
    });
    expect(await prepare(s.deps)).toEqual(REFUSED);
  });

  test("a multisig list that cannot be read refuses (fail closed)", async () => {
    const s = await setup();
    const deps = {
      ...s.deps,
      multisigStore: {
        listMultisigs: async () => {
          throw new Error("storage");
        },
      },
    } as unknown as QuantumOpsDeps;
    expect(await prepare(deps)).toEqual(REFUSED);
  });

  test("a wallet that cannot read multisigs at all refuses (fail closed)", async () => {
    const s = await setup();
    const deps = {
      ...s.deps,
      multisigStore: { listMultisigs: async () => [watched] },
    } as unknown as QuantumOpsDeps;
    expect(await prepare(deps)).toEqual(REFUSED);
  });
});

describe("turn-on failures never surface a raw message (review finding 7)", () => {
  test("an unexpected failure after signing is status unknown, with the hash, still pending", async () => {
    const s = await setup("crash-after-sign");
    const response = await s.turnOn();
    expect(JSON.stringify(response)).not.toContain("internal");
    expect(response).toMatchObject({ transactionHash: TX });
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeDefined();
  });

  test("an unexpected failure before signing is the reviewed refusal", async () => {
    const s = await setup("crash-before-sign");
    expect(await s.turnOn()).toEqual({
      error: "Couldn't turn on quantum protection. Nothing was sent.",
    });
  });

  test("a curated refusal keeps its diagnostic and leaves nothing pending", async () => {
    const s = await setup("refused");
    expect(await s.turnOn()).toEqual({ error: "nonce too old" });
    expect((await s.service.readPqPending(PASS))[s.account.id]).toBeUndefined();
  });
});
