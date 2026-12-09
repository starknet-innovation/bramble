/**
 * An explicit deployment, ordinary or protected, keeps the hash it signed: the
 * submit reports it before the deployment is sent, so a lost reply (or one
 * naming another hash) answers submission-unknown with that hash and files it
 * in Activity, where the reconciler settles it. A failure that sent nothing is
 * still a plain refusal with no row, and a retry that signs the same
 * deployment leaves one row.
 */
import { describe, expect, test } from "bun:test";
import { WalletError } from "@bramble/core/errors";
import { createPreferencesStore, type WalletPreferences } from "@bramble/settings/preferences";
import { IndeterminateRpcWriteError } from "@bramble/starknet/provider";
import type { TransactionStatusReport } from "@bramble/starknet/rpc";
import { createMemoryStore } from "@bramble/store/kv";
import { createActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { PqSignerRef } from "@bramble/wallet-model/post-quantum";
import { submitReviewedAccountDeployment } from "../../../apps/extension/src/background/accounts/deployment-ops";
import { submitReviewedPqDeployment } from "../../../apps/extension/src/background/accounts/pq-deploy-ops";
import type { RuntimeRpc } from "../../../apps/extension/src/background/runtime/runtime-rpc";
import {
  type ReconcileDeps,
  reconcileScope,
} from "../../../apps/extension/src/background/transactions/tx-reconcile";

const account = {
  accountContractType: "openzeppelin",
  address: "0x5f2e32c4194a84254a18763bbbd2fa4ee9bd3140d665d868a5a2ccd5f583f06",
  classHash: "0x11c4e33b11eae2f9d15a04b580ce9b925f37ce863990508e079a1dedbc35908",
  derivation: { accountIndex: 1, addressIndex: 0, kind: "starknet-bip44" },
  id: "SN_SEPOLIA:0x5f2e32c4194a84254a18763bbbd2fa4ee9bd3140d665d868a5a2ccd5f583f06",
  networkId: "SN_SEPOLIA",
  publicKeyX: "0xabc1",
  publicKeyY: "0xdef",
} as AccountRef;
const signer: PqSignerRef = { mode: 1, origin: "created", publicKey: ["0x1", "0x2"], scheme: 1 };
const FEE = { overallFee: "1000", unit: "FRI" } as const;
const SIGNED = "0x123";
const LOST = new IndeterminateRpcWriteError("Transaction status is unknown.");
const MISMATCH = new IndeterminateRpcWriteError(
  "RPC accepted a different transaction hash. Check on-chain state before retrying.",
);

type Send = (journal: (hash: string) => Promise<void>) => Promise<string>;

// A node send that journals `SIGNED` and then answers as `send` says.
const signedThen =
  (outcome: "accepted" | Error): Send =>
  async (journal) => {
    await journal(SIGNED);
    if (outcome instanceof Error) throw outcome;
    return SIGNED;
  };

const stores = () => ({
  activity: createActivityLog({ now: () => 1, store: createMemoryStore() }),
  preferencesStore: createPreferencesStore({ store: createMemoryStore() }),
});

const ordinary = (send: Send) => {
  const base = stores();
  const deps = {
    ...base,
    runtimeRpc: {
      getDeploymentStatus: async () => false,
      submitAccountDeployment: async (
        input: Parameters<RuntimeRpc["submitAccountDeployment"]>[0],
      ) => ({
        transactionHash: await send(async (transactionHash) => {
          await input.onSigned?.({ nonce: "0x0", senderAddress: account.address, transactionHash });
        }),
      }),
    } as unknown as RuntimeRpc,
  };
  const submit = () =>
    submitReviewedAccountDeployment(deps, {
      account,
      isAuthorized: () => true,
      networkId: account.networkId,
      reviewedFee: FEE,
      signHash: async () => ({ publicKey: "0xabc1", r: "0x1", s: "0x2" }),
    });
  return { ...base, submit };
};

const protectedDeploy = (send: Send) => {
  const base = stores();
  const submit = () =>
    submitReviewedPqDeployment(
      {
        ...base,
        pqDeploymentRpc: {
          estimate: async () => FEE,
          submit: async (input) =>
            send(async (transactionHash) => {
              await input.onSigned?.({
                nonce: "0x0",
                senderAddress: account.address,
                transactionHash,
              });
            }),
        },
        runtimeRpc: { getDeploymentStatus: async () => false },
        wallet: {
          readPqSigners: async () => ({ [account.id]: signer }),
          signAccountHash: async () => ["1", "1", "0x1", "0x2"],
        },
      },
      { account, isAuthorized: () => true, reviewedFee: FEE, signer, vaultPassphrase: "pw" },
    );
  return { ...base, submit };
};

const rows = async (activity: ReturnType<typeof stores>["activity"]) =>
  (await activity.list()).map((entry) => [entry.hash, entry.kind, entry.summary]);

const preferences: WalletPreferences = {
  activeNetworkId: "SN_SEPOLIA",
  addressBook: [],
  schemaVersion: 1,
  tokens: [],
};

for (const [name, lane] of [
  ["ordinary", ordinary],
  ["protected", protectedDeploy],
] as const) {
  describe(`${name} deployment journal`, () => {
    test("a lost reply answers submission-unknown with the signed hash and files it", async () => {
      const { activity, submit } = lane(signedThen(LOST));
      expect(await submit()).toEqual({
        error: LOST.message,
        submissionUnknown: true,
        transactionHash: SIGNED,
      });
      expect(await rows(activity)).toEqual([[SIGNED, "deploy", "Deploy account contract"]]);
    });

    test("a reply naming another hash files the signed one, never the other", async () => {
      const { activity, submit } = lane(signedThen(MISMATCH));
      expect(await submit()).toEqual({
        error: MISMATCH.message,
        submissionUnknown: true,
        transactionHash: SIGNED,
      });
      expect(await rows(activity)).toEqual([[SIGNED, "deploy", "Deploy account contract"]]);
    });

    test("a refusal after signing sent nothing: rethrown, no row", async () => {
      const { activity, submit } = lane(signedThen(new WalletError("node refused")));
      await expect(submit()).rejects.toThrow("node refused");
      expect(await activity.list()).toEqual([]);
    });

    test("a retry that signs the same deployment leaves one row", async () => {
      let attempt = 0;
      const { activity, submit } = lane(async (journal) =>
        signedThen(attempt++ === 0 ? LOST : "accepted")(journal),
      );
      await submit();
      expect(await submit()).toEqual({ ok: true, transactionHash: SIGNED });
      expect(await rows(activity)).toEqual([[SIGNED, "deploy", "Deploy account contract"]]);
    });

    test("the reconciler settles the filed deployment from the chain", async () => {
      const { activity, submit } = lane(signedThen(LOST));
      await submit();
      const reports: Record<string, TransactionStatusReport> = {
        [SIGNED]: { finalizedOnL1: false, found: true, seen: true, status: "accepted" },
      };
      const deps: ReconcileDeps = {
        activity,
        preferencesStore: { read: async () => preferences },
        runtimeRpc: {
          getTransactionStatuses: async ({ hashes }: { readonly hashes: readonly string[] }) =>
            Object.fromEntries(
              hashes.flatMap((hash) => (reports[hash] ? [[hash, reports[hash]]] : [])),
            ),
        } as unknown as RuntimeRpc,
      };
      const settled = await reconcileScope(
        deps,
        { accountId: account.id, networkId: account.networkId },
        2,
      );
      expect(settled.map((entry) => [entry.hash, entry.status])).toEqual([[SIGNED, "accepted"]]);
    });
  });
}
