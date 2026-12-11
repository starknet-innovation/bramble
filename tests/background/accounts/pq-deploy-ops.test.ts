/**
 * First deployment of an account created protected (issue 1140): only a
 * signer recorded as "created" routes here; the review quotes without
 * submitting; the submission passes the reviewed fee and the vault's full
 * account signer, files the deploy in Activity, and never signs once the
 * reviewing session has changed, nor sends a signature that finished after it
 * changed; an already deployed account is refused.
 */
import { describe, expect, test } from "bun:test";
import { createPreferencesStore } from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import { createActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import type { PqSignerRef } from "@bramble/wallet-model/post-quantum";
import {
  createdPqSigner,
  type PqDeployDeps,
  submitReviewedPqDeployment,
} from "../../../apps/extension/src/background/accounts/pq-deploy-ops";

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
const HASH = "0x123";

const harness = (deployed = false) => {
  const calls: { estimate: unknown[]; signed: string[]; submit: unknown[] } = {
    estimate: [],
    signed: [],
    submit: [],
  };
  const activity = createActivityLog({ now: () => 1, store: createMemoryStore() });
  const deps: PqDeployDeps = {
    activity,
    pqDeploymentRpc: {
      estimate: async (input, _urls, sign) => {
        calls.estimate.push(input);
        await sign("0xabc");
        return FEE;
      },
      submit: async (input) => {
        calls.submit.push(input.reviewedFee);
        await input.signAccountHash("0xdef");
        return HASH;
      },
    },
    preferencesStore: createPreferencesStore({ store: createMemoryStore() }),
    runtimeRpc: { getDeploymentStatus: async () => deployed },
    wallet: {
      readPqSigners: async () => ({ [account.id]: signer }),
      signAccountHash: async ({ messageHash }) => {
        calls.signed.push(messageHash);
        return ["1", "1", "0x1", "0x2"];
      },
    },
  };
  return { activity, calls, deps };
};

describe("pq deploy ops", () => {
  test("only a signer recorded as created routes to the protected deploy", async () => {
    const { deps } = harness();
    expect(await createdPqSigner(deps.wallet, account.id, "pw")).toEqual(signer);
    const upgraded = {
      ...deps.wallet,
      readPqSigners: async () => ({ [account.id]: { ...signer, origin: "upgraded" as const } }),
    };
    expect(await createdPqSigner(upgraded, account.id, "pw")).toBeNull();
    const failing = { ...deps.wallet, readPqSigners: async () => Promise.reject(new Error("x")) };
    expect(await createdPqSigner(failing, account.id, "pw")).toBeNull();
  });

  test("reviews without submitting, then submits under the reviewed fee", async () => {
    const { activity, calls, deps } = harness();
    const base = { account, isAuthorized: () => true, signer, vaultPassphrase: "pw" };
    expect(await submitReviewedPqDeployment(deps, base)).toEqual({ feeReview: FEE, ok: true });
    expect(calls.submit).toEqual([]);
    expect(await submitReviewedPqDeployment(deps, { ...base, reviewedFee: FEE })).toEqual({
      ok: true,
      transactionHash: HASH,
    });
    expect(calls.submit).toEqual([FEE]);
    expect(calls.signed).toEqual(["0xabc", "0xdef"]);
    expect((await activity.list()).map((entry) => [entry.hash, entry.kind])).toEqual([
      [HASH, "deploy"],
    ]);
  });

  test("never signs once the reviewing session changed", async () => {
    const { calls, deps } = harness();
    await expect(
      submitReviewedPqDeployment(deps, {
        account,
        isAuthorized: () => false,
        reviewedFee: FEE,
        signer,
        vaultPassphrase: "pw",
      }),
    ).rejects.toThrow("wallet locked");
    expect(calls.signed).toEqual([]);
  });

  test("a lock during the seconds-long signature voids it before it is sent", async () => {
    const { calls, deps } = harness();
    let authorized = true;
    const sent: unknown[] = [];
    const locking = {
      ...deps,
      pqDeploymentRpc: {
        estimate: deps.pqDeploymentRpc?.estimate ?? (async () => FEE),
        submit: async (
          input: Parameters<NonNullable<PqDeployDeps["pqDeploymentRpc"]>["submit"]>[0],
        ) => {
          expect(input.isAuthorized?.()).toBe(true);
          await input.signAccountHash("0xdef");
          sent.push(input);
          return HASH;
        },
      },
      wallet: {
        ...deps.wallet,
        signAccountHash: async ({ messageHash }: { readonly messageHash: string }) => {
          calls.signed.push(messageHash);
          authorized = false; // the wallet locks while the signature is computed
          return ["1", "1", "0x1", "0x2"];
        },
      },
    } as PqDeployDeps;
    await expect(
      submitReviewedPqDeployment(locking, {
        account,
        isAuthorized: () => authorized,
        reviewedFee: FEE,
        signer,
        vaultPassphrase: "pw",
      }),
    ).rejects.toThrow("wallet locked");
    expect(calls.signed).toEqual(["0xdef"]);
    expect(sent).toEqual([]);
  });

  test("an already deployed account is refused by name", async () => {
    const { calls, deps } = harness(true);
    expect(
      await submitReviewedPqDeployment(deps, {
        account,
        isAuthorized: () => true,
        signer,
        vaultPassphrase: "pw",
      }),
    ).toEqual({ error: "account already deployed" });
    expect(calls.estimate).toEqual([]);
  });
});
