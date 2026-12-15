/**
 * An open Argent intent whose nonce a co-signer already consumed.
 *
 * This wallet may hold one of two signatures, or the full set it never
 * broadcast. Refresh reads the account nonce and the exact prepared hash.
 * A seen accepted or in-flight hash is recorded submitted and journaled. A
 * definitive miss, rejection, or revert is marked stale with reason `nonce`.
 * A failed or unclassified read leaves the intent open.
 */
import { describe, expect, test } from "bun:test";
import {
  type ArgentMultisigSigningIntent,
  staleArgentMultisigIntent,
} from "@bramble/multisig/repository";
import { locallyDerivedImportedIntent } from "../../../apps/extension/src/background/multisig/multisig-inputs";
import { ARGENT_INTENT_RESEND_UNCONFIRMED } from "../../../apps/extension/src/background/multisig/multisig-stale-intents";
import {
  HARNESS_MULTISIG_ID,
  HARNESS_TARGET,
  harnessAccountA,
  harnessAccountB,
  makeMultisigHarness,
  harnessExtensionSender as sender,
} from "../../support/multisig-harness";

const CALLS = [
  {
    calldata: ["0x999", "0x1388", "0x0"],
    contractAddress: HARNESS_TARGET,
    entrypoint: "transfer",
  },
];

type Sighting = "accepted" | "pending" | "absent" | "rejected" | "reverted" | "odd" | "fails";

const reportFor = (sighting: Exclude<Sighting, "absent" | "fails">) => {
  if (sighting === "odd") {
    return { finalizedOnL1: false, found: true, seen: false, status: "pending" as const };
  }
  const status =
    sighting === "accepted"
      ? ("accepted" as const)
      : sighting === "rejected"
        ? ("rejected" as const)
        : sighting === "reverted"
          ? ("reverted" as const)
          : ("pending" as const);
  return { finalizedOnL1: false, found: true, seen: true, status };
};

const setup = async () => {
  const chain = {
    lookups: 0,
    nonce: 7n,
    nonceError: false,
    nonceRaw: undefined as string | undefined,
    nonceReads: 0,
    sighting: "absent" as Sighting,
  };
  const harness = await makeMultisigHarness({
    getNonce: () => {
      chain.nonceReads += 1;
      if (chain.nonceError) throw new Error("nonce unavailable");
      return chain.nonceRaw ?? `0x${chain.nonce.toString(16)}`;
    },
    async getTransactionStatuses(hash) {
      chain.lookups += 1;
      const sighting = chain.sighting;
      if (sighting === "fails") throw new Error("node unavailable");
      if (sighting === "absent") return {};
      return { [hash]: reportFor(sighting) };
    },
  });
  const call = (message: Record<string, unknown>) =>
    harness.handler(message, sender) as Promise<Record<string, unknown>>;
  const prepare = () =>
    call({
      calls: CALLS,
      multisigId: HARNESS_MULTISIG_ID,
      type: "wallet.prepareArgentMultisigIntent",
    });
  const sign = (intentId: string, signerAccountId: string) =>
    call({ intentId, signerAccountId, type: "wallet.signArgentMultisigIntent" });
  const intentFrom = (response: Record<string, unknown>): ArgentMultisigSigningIntent =>
    response["intent"] as ArgentMultisigSigningIntent;
  const collect = async (signers: readonly string[]) => {
    let intent = intentFrom(await prepare());
    for (const signerAccountId of signers)
      intent = intentFrom(await sign(intent.id, signerAccountId));
    return intent;
  };
  const refresh = () => call({ multisigId: HARNESS_MULTISIG_ID, type: "wallet.refreshMultisig" });
  const stored = (id: string) => harness.multisigStore.getIntent(id);
  return { chain, collect, harness, intentFrom, prepare, refresh, sign, stored };
};

describe("refresh of an intent whose nonce was consumed", () => {
  test("a 1-of-2 hash seen accepted or pending is submitted and journaled", async () => {
    for (const sighting of ["accepted", "pending"] as const) {
      const t = await setup();
      const mine = await t.collect([harnessAccountA.id]);
      expect(mine.state).toBe("collecting");
      expect(mine.signatures).toHaveLength(1);
      t.chain.nonce = 8n;
      t.chain.sighting = sighting;

      const response = await t.refresh();
      const stored = await t.stored(mine.id);

      expect(response["ok"]).toBe(true);
      expect(stored).toMatchObject({
        broadcastTransactionHash: mine.prepared.transactionHash,
        signatures: mine.signatures,
        state: "submitted",
      });
      expect(
        (response["intents"] as readonly ArgentMultisigSigningIntent[] | undefined)?.find(
          (intent) => intent.id === mine.id,
        )?.state,
      ).toBe("submitted");
      expect(await t.harness.activity.list()).toEqual([
        expect.objectContaining({ hash: mine.prepared.transactionHash, status: "pending" }),
      ]);
    }
  });

  test("an unsigned copy is submitted from the same hash observation", async () => {
    const t = await setup();
    const mine = await t.collect([]);
    expect(mine.signatures).toEqual([]);
    t.chain.nonce = 8n;
    t.chain.sighting = "accepted";

    await t.refresh();

    expect(await t.stored(mine.id)).toMatchObject({
      broadcastTransactionHash: mine.prepared.transactionHash,
      signatures: [],
      state: "submitted",
    });
  });

  test("a fully signed ready copy is submitted when its hash is accepted", async () => {
    const t = await setup();
    const ready = await t.collect([harnessAccountA.id, harnessAccountB.id]);
    expect(ready.state).toBe("ready");
    t.chain.nonce = 8n;
    t.chain.sighting = "accepted";

    await t.refresh();

    expect(await t.stored(ready.id)).toMatchObject({
      broadcastTransactionHash: ready.prepared.transactionHash,
      state: "submitted",
    });
    expect((await t.harness.activity.list()).map((entry) => entry.hash)).toEqual([
      ready.prepared.transactionHash,
    ]);
  });

  test("a fully signed copy the chain reverted stays stale and is journaled as reverted", async () => {
    const t = await setup();
    const ready = await t.collect([harnessAccountA.id, harnessAccountB.id]);
    t.chain.nonce = 8n;
    t.chain.sighting = "reverted";

    await t.refresh();

    expect(await t.stored(ready.id)).toMatchObject({
      staleOutcome: "reverted",
      staleReason: "nonce",
      state: "stale",
    });
    expect(await t.stored(ready.id)).not.toHaveProperty("broadcastTransactionHash");
    expect((await t.harness.activity.list()).map((entry) => entry.hash)).toEqual([
      ready.prepared.transactionHash,
    ]);
  });

  test("a fully signed copy the sequencer rejected is stale, not journaled", async () => {
    const t = await setup();
    const ready = await t.collect([harnessAccountA.id, harnessAccountB.id]);
    t.chain.nonce = 8n;
    t.chain.sighting = "rejected";

    await t.refresh();

    expect(await t.stored(ready.id)).toMatchObject({
      staleOutcome: "rejected",
      staleReason: "nonce",
      state: "stale",
    });
    expect(await t.harness.activity.list()).toEqual([]);
  });

  test("a miss marks a partial copy stale and the same calls wait for confirmation", async () => {
    const t = await setup();
    const mine = await t.collect([harnessAccountA.id]);
    t.chain.nonce = 8n;
    t.chain.sighting = "absent";

    await t.refresh();

    expect(await t.stored(mine.id)).toMatchObject({ staleReason: "nonce", state: "stale" });
    expect(await t.stored(mine.id)).not.toHaveProperty("broadcastTransactionHash");
    expect((await t.stored(mine.id))?.staleOutcome).toBeUndefined();
    expect(await t.harness.activity.list()).toEqual([]);
    await expect(t.prepare()).resolves.toEqual({ error: ARGENT_INTENT_RESEND_UNCONFIRMED });
  });

  test("a partial rejection or revert is a nonce miss, not an execution", async () => {
    for (const sighting of ["rejected", "reverted"] as const) {
      const t = await setup();
      const mine = await t.collect([harnessAccountA.id]);
      t.chain.nonce = 8n;
      t.chain.sighting = sighting;

      await t.refresh();

      expect(await t.stored(mine.id)).toMatchObject({ staleReason: "nonce", state: "stale" });
      expect((await t.stored(mine.id))?.staleOutcome).toBeUndefined();
      expect(await t.harness.activity.list()).toEqual([]);
    }
  });

  test("a recorded config reason survives a consumed nonce until the hash is seen", async () => {
    const t = await setup();
    const intent = await t.collect([harnessAccountA.id]);
    expect(
      await t.harness.multisigStore.upsertIntent(staleArgentMultisigIntent(intent, "config")),
    ).toBe("stored");
    t.chain.nonce = 8n;
    t.chain.sighting = "absent";

    await t.refresh();

    expect(await t.stored(intent.id)).toMatchObject({ staleReason: "config", state: "stale" });
    t.chain.sighting = "accepted";
    await t.refresh();
    expect(await t.stored(intent.id)).toMatchObject({
      broadcastTransactionHash: intent.prepared.transactionHash,
      state: "submitted",
    });
    expect((await t.stored(intent.id))?.staleReason).toBeUndefined();
  });

  test("a fee reason becomes nonce once that nonce is consumed and the hash is absent", async () => {
    const t = await setup();
    const intent = await t.collect([harnessAccountA.id]);
    expect(
      await t.harness.multisigStore.upsertIntent(staleArgentMultisigIntent(intent, "fee")),
    ).toBe("stored");
    t.chain.nonce = 8n;
    t.chain.sighting = "absent";

    await t.refresh();

    expect(await t.stored(intent.id)).toMatchObject({ staleReason: "nonce", state: "stale" });
  });

  test("a later sighting of a partial stale hash records it submitted", async () => {
    const t = await setup();
    const mine = await t.collect([harnessAccountA.id]);
    t.chain.nonce = 8n;
    t.chain.sighting = "absent";
    await t.refresh();
    expect((await t.stored(mine.id))?.state).toBe("stale");

    t.chain.sighting = "accepted";
    await t.refresh();

    expect(await t.stored(mine.id)).toMatchObject({
      broadcastTransactionHash: mine.prepared.transactionHash,
      signatures: mine.signatures,
      state: "submitted",
    });
    expect((await t.harness.activity.list()).map((entry) => entry.hash)).toEqual([
      mine.prepared.transactionHash,
    ]);
  });

  test("a failed or unclassified read, or a nonce that is still current, leaves it collecting", async () => {
    const t = await setup();
    const mine = await t.collect([harnessAccountA.id]);

    t.chain.sighting = "accepted";
    await t.refresh();
    expect((await t.stored(mine.id))?.state).toBe("collecting");
    expect(t.chain.lookups).toBe(0);

    t.chain.nonce = 8n;
    t.chain.sighting = "fails";
    await t.refresh();
    expect((await t.stored(mine.id))?.state).toBe("collecting");
    expect(t.chain.lookups).toBe(1);

    t.chain.sighting = "odd";
    await t.refresh();
    expect((await t.stored(mine.id))?.state).toBe("collecting");

    t.chain.sighting = "accepted";
    t.chain.nonceError = true;
    const lookups = t.chain.lookups;
    await t.refresh();
    expect((await t.stored(mine.id))?.state).toBe("collecting");
    expect(t.chain.lookups).toBe(lookups);

    t.chain.nonceError = false;
    t.chain.nonceRaw = "nope";
    await t.refresh();
    expect((await t.stored(mine.id))?.state).toBe("collecting");
    expect(t.chain.lookups).toBe(lookups);
  });

  test("the intent at the current nonce stays collecting after an older one is submitted", async () => {
    const t = await setup();
    const older = await t.collect([harnessAccountA.id]);
    t.chain.nonce = 8n;
    t.chain.sighting = "accepted";
    await t.refresh();
    expect((await t.stored(older.id))?.state).toBe("submitted");

    const current = t.intentFrom(await t.prepare());
    const signed = t.intentFrom(await t.sign(current.id, harnessAccountA.id));
    expect(signed.prepared.nonce).toBe("0x8");
    const lookups = t.chain.lookups;
    await t.refresh();

    expect((await t.stored(signed.id))?.state).toBe("collecting");
    expect((await t.stored(older.id))?.state).toBe("submitted");
    expect(t.chain.lookups).toBe(lookups);
  });

  test("a submitted hash can be sent again as a new intent, and an import cannot claim it", async () => {
    const t = await setup();
    const mine = await t.collect([harnessAccountA.id]);
    t.chain.nonce = 8n;
    t.chain.sighting = "accepted";
    await t.refresh();

    const next = t.intentFrom(await t.prepare());
    expect(next.state).toBe("collecting");
    expect(next.prepared.nonce).toBe("0x8");
    expect(next.id).not.toBe(mine.id);

    const imported = locallyDerivedImportedIntent({
      ...mine,
      broadcastTransactionHash: mine.prepared.transactionHash,
      state: "submitted",
    });
    expect(imported.state).toBe("collecting");
    expect(imported.broadcastTransactionHash).toBeUndefined();
    expect(imported.signatures).toEqual(mine.signatures);
  });
});
