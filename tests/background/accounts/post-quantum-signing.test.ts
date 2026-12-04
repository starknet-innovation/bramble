/**
 * Every invoke lane signs a protected account post-quantum (issue 1140): the
 * runtime RPC wrapper adds the vault's full signer to estimates and
 * submissions for an account the guard settles as protected, and leaves every
 * other account, and a locked session, untouched. Off-chain signatures
 * (SNIP-12, SNIP-9) take the same decision.
 */
import { describe, expect, test } from "bun:test";
import type { InvokeInput } from "@bramble/starknet/rpc-submit";
import {
  type PqSigningDeps,
  protectedAccountSigner,
  withPostQuantumSigning,
} from "../../../apps/extension/src/background/accounts/post-quantum-signing";
import type { RuntimeRpc } from "../../../apps/extension/src/background/runtime/runtime-rpc";

const protectedId = "SN_SEPOLIA:0x1";

const accountFor = (id: string, accountContractType = "openzeppelin") => ({
  accountContractType,
  address: id.split(":")[1] ?? "0x0",
  classHash: "0x5678",
  derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" },
  id,
  networkId: "SN_SEPOLIA",
});

const input = (id: string, accountContractType = "openzeppelin") =>
  ({ account: accountFor(id, accountContractType), calls: [{}] }) as unknown as InvokeInput;

const signingDeps = (signed: string[] = []): PqSigningDeps =>
  ({
    // Nothing else is protected on chain.
    chain: async () => ({ key: [], state: { status: "unprotected" } }),
    preferencesStore: { read: async () => ({}) },
    wallet: {
      readPqPending: async () => ({}),
      readPqSigners: async () => ({
        [protectedId]: { mode: 1, origin: "upgraded", publicKey: ["0x1", "0x2"], scheme: 1 },
      }),
      signAccountHash: async ({ messageHash }: { messageHash: string }) => {
        signed.push(messageHash);
        return ["1", "1", "0xr", "0xs"];
      },
    },
  }) as unknown as PqSigningDeps;

const harness = (passphrase: string | null) => {
  const seen: InvokeInput[] = [];
  const rpc = {
    estimateInvokeFee: async (value: InvokeInput) => {
      seen.push(value);
      return { overallFee: "1", unit: "FRI" };
    },
    submitInvokeTransaction: async (value: InvokeInput) => {
      seen.push(value);
      return { deploymentTransactionHash: null, transactionHash: "0x9" };
    },
  } as unknown as RuntimeRpc;
  const signed: string[] = [];
  const session = { generation: () => 1, isUnlocked: () => true, peekPassphrase: () => passphrase };
  return { rpc: withPostQuantumSigning(rpc, signingDeps(signed), session), seen, signed };
};

describe("withPostQuantumSigning", () => {
  test("a protected account is estimated and signed with its post-quantum signer", async () => {
    const { rpc, seen, signed } = harness("correct horse battery staple");
    await rpc.estimateInvokeFee(input(protectedId));
    await rpc.submitInvokeTransaction(input(protectedId));
    expect(seen.map((value) => value.pq?.scheme)).toEqual([1, 1]);
    expect(await seen[1]?.pq?.signAccountHash("0xabc")).toEqual(["1", "1", "0xr", "0xs"]);
    expect(signed).toEqual(["0xabc"]);
  });

  test("other accounts, other families and a locked session are untouched", async () => {
    const unlocked = harness("correct horse battery staple");
    await unlocked.rpc.submitInvokeTransaction(input("SN_SEPOLIA:0x2"));
    await unlocked.rpc.submitInvokeTransaction(input(protectedId, "argent"));
    expect(unlocked.seen.map((value) => value.pq)).toEqual([undefined, undefined]);
    const locked = harness(null);
    await locked.rpc.submitInvokeTransaction(input(protectedId));
    expect(locked.seen[0]?.pq).toBeUndefined();
  });
});

describe("protectedAccountSigner (SNIP-12 and SNIP-9)", () => {
  test("a protected account gets its full signer", async () => {
    const signer = await protectedAccountSigner(
      signingDeps(),
      accountFor(protectedId) as never,
      "correct horse battery staple",
    );
    expect(await signer?.("0x5")).toEqual(["1", "1", "0xr", "0xs"]);
  });

  test("any other account keeps its Stark signer", async () => {
    for (const account of [accountFor("SN_SEPOLIA:0x2"), accountFor(protectedId, "argent")]) {
      expect(
        await protectedAccountSigner(
          signingDeps(),
          account as never,
          "correct horse battery staple",
        ),
      ).toBeNull();
    }
  });
});
