/** Argent multisig response guards and runtime messaging preserve frozen authority. */
import { describe, expect, test } from "bun:test";
import {
  isArgentMultisigDeploymentReviewResponse,
  isArgentMultisigDeployResponse,
  isArgentMultisigIntentResponse,
  isArgentMultisigResponse,
  isArgentMultisigsResponse,
  isMultisigSignerResponse,
} from "../../../../src/popup/responses/multisig-responses";
import { createMultisigClient } from "../../../../src/sidepanel/journeys/multisig/multisig-runtime";
import { makeArgentMultisigFixture } from "../../../support/argent-multisig-fixtures";

describe("Argent multisig response validators", () => {
  test("accept exact watched-account and frozen-intent envelopes", async () => {
    const fixture = await makeArgentMultisigFixture();
    expect(
      isArgentMultisigsResponse({
        intents: [fixture.intent],
        multisigs: [fixture.view],
        ok: true,
      }),
    ).toBe(true);
    expect(
      isArgentMultisigResponse({ intents: [fixture.intent], multisig: fixture.view, ok: true }),
    ).toBe(true);
    expect(
      isArgentMultisigIntentResponse({
        feeReview: { overallFee: "44", unit: "FRI" },
        intent: fixture.intent,
        intentPackage: fixture.intentPackage,
        ok: true,
      }),
    ).toBe(true);
    expect(
      isMultisigSignerResponse({
        ok: true,
        signer: { accountContractType: "argent", address: "0x123", publicKeyX: "0x456" },
      }),
    ).toBe(true);
  });

  test("rejects unknown fields, hash tampering, and a package for another intent", async () => {
    const fixture = await makeArgentMultisigFixture();
    expect(
      isArgentMultisigsResponse({
        extra: true,
        intents: [fixture.intent],
        multisigs: [fixture.view],
        ok: true,
      }),
    ).toBe(false);
    expect(
      isArgentMultisigIntentResponse({
        intent: {
          ...fixture.intent,
          prepared: { ...fixture.intent.prepared, transactionHash: "0x456" },
        },
        ok: true,
      }),
    ).toBe(false);
    expect(
      isArgentMultisigIntentResponse({
        intent: fixture.intent,
        intentPackage: {
          ...fixture.intentPackage,
          intent: { ...fixture.intent, id: `${fixture.intent.id}:other` },
        },
        ok: true,
      }),
    ).toBe(false);
    expect(
      isArgentMultisigIntentResponse({
        intent: fixture.intent,
        intentPackage: {
          ...fixture.intentPackage,
          intent: { ...fixture.intent, summary: "different authority description" },
        },
        ok: true,
      }),
    ).toBe(false);
    expect(
      isArgentMultisigResponse({
        intents: [],
        multisig: { ...fixture.view, authorityStatus: "unsupported-signers" },
        ok: true,
      }),
    ).toBe(false);
  });

  test("validates deployment review and requires the deployed address to match the record", async () => {
    const fixture = await makeArgentMultisigFixture();
    expect(
      isArgentMultisigDeploymentReviewResponse({
        deploymentReview: fixture.deploymentReview,
        ok: true,
      }),
    ).toBe(true);
    expect(
      isArgentMultisigDeployResponse({
        address: fixture.record.address,
        multisig: fixture.view,
        ok: true,
        transactionHash: "0x456",
      }),
    ).toBe(true);
    expect(
      isArgentMultisigDeployResponse({
        address: "0x999",
        multisig: fixture.view,
        ok: true,
        transactionHash: "0x456",
      }),
    ).toBe(false);
    expect(
      isArgentMultisigDeployResponse({
        address: fixture.record.address,
        multisig: {
          ...fixture.view,
          config: null,
          deployed: null,
          deploymentPending: true,
        },
        ok: true,
        transactionHash: "0x456",
      }),
    ).toBe(true);
    expect(
      isArgentMultisigDeployResponse({
        address: fixture.record.address,
        multisig: { ...fixture.view, deployed: false, deploymentPending: true },
        ok: true,
        transactionHash: "0x456",
      }),
    ).toBe(false);
  });
});

describe("createMultisigClient", () => {
  test("uses dedicated Argent messages and returns only validated frozen results", async () => {
    const fixture = await makeArgentMultisigFixture();
    const messages: unknown[] = [];
    const client = createMultisigClient({
      async sendMessage(message) {
        messages.push(message);
        const type = (message as { readonly type?: string }).type;
        if (type === "wallet.multisigs") {
          return { intents: [fixture.intent], multisigs: [fixture.view], ok: true };
        }
        if (type === "wallet.refreshMultisig") {
          return { intents: [fixture.intent], multisig: fixture.view, ok: true };
        }
        if (type === "wallet.prepareArgentMultisigIntent") {
          return {
            feeReview: { overallFee: "44", unit: "FRI" },
            intent: fixture.intent,
            intentPackage: fixture.intentPackage,
            ok: true,
          };
        }
        if (type === "wallet.signArgentMultisigIntent") {
          return { intent: fixture.intent, ok: true };
        }
        if (type === "wallet.resolveMultisigSigner") {
          return {
            ok: true,
            signer: { accountContractType: "argent", address: "0x123", publicKeyX: "0x456" },
          };
        }
        if (type === "wallet.syncArgentMultisigIntents") {
          return { imported: 0, intentIds: [], ok: true, received: 0, strk20Key: "none" };
        }
        if (type === "wallet.shareArgentMultisigIntent") {
          return { ok: true, recipients: 1, relays: 2, totalRecipients: 1 };
        }
        return { error: "unexpected message" };
      },
    });

    await expect(client.loadMultisigs()).resolves.toEqual({
      intents: [fixture.intent],
      multisigs: [fixture.view],
    });
    await expect(client.refreshMultisig(fixture.record.id)).resolves.toEqual({
      intents: [fixture.intent],
      multisig: fixture.view,
    });
    await expect(client.refreshMultisig(fixture.record.id)).resolves.toEqual({
      intents: [fixture.intent],
      multisig: fixture.view,
    });
    await expect(
      client.prepareIntent(fixture.record.id, [
        { calldata: ["0x1"], contractAddress: "0xdef", entrypoint: "transfer" },
      ]),
    ).resolves.toEqual({
      feeReview: { overallFee: "44", unit: "FRI" },
      intent: fixture.intent,
      intentPackage: fixture.intentPackage,
    });
    await expect(client.refreshMultisig(fixture.record.id)).resolves.toEqual({
      intents: [fixture.intent],
      multisig: fixture.view,
    });
    await expect(
      client.signIntent(fixture.intent.id, fixture.status.activeAccountId ?? ""),
    ).resolves.toEqual({
      intent: fixture.intent,
    });
    await expect(client.resolveSigner("0x123", "SN_MAIN")).resolves.toEqual({
      accountContractType: "argent",
      address: "0x123",
      publicKeyX: "0x456",
    });
    await expect(client.syncIntents(fixture.record.id)).resolves.toEqual({
      imported: 0,
      intentIds: [],
      received: 0,
      strk20Key: "none",
    });
    await expect(client.shareIntent(fixture.intent.id)).resolves.toEqual({
      recipients: 1,
      totalRecipients: 1,
    });
    expect(messages).toEqual([
      { type: "wallet.multisigs" },
      { multisigId: fixture.record.id, type: "wallet.refreshMultisig" },
      {
        calls: [{ calldata: ["0x1"], contractAddress: "0xdef", entrypoint: "transfer" }],
        multisigId: fixture.record.id,
        type: "wallet.prepareArgentMultisigIntent",
      },
      { multisigId: fixture.record.id, type: "wallet.refreshMultisig" },
      {
        intentId: fixture.intent.id,
        signerAccountId: fixture.status.activeAccountId,
        type: "wallet.signArgentMultisigIntent",
      },
      { address: "0x123", networkId: "SN_MAIN", type: "wallet.resolveMultisigSigner" },
      { multisigId: fixture.record.id, type: "wallet.syncArgentMultisigIntents" },
      { intentId: fixture.intent.id, type: "wallet.shareArgentMultisigIntent" },
    ]);
  });

  test("fails closed on malformed runtime responses", async () => {
    const client = createMultisigClient({ sendMessage: async () => ({ ok: true }) });
    await expect(client.loadMultisigs()).resolves.toBe("error");
    await expect(client.submitIntent("intent-id")).rejects.toThrow(
      "submit Ready multisig intent failed",
    );
  });

  test("never treats a cached registry view as a fresh authority refresh", async () => {
    const fixture = await makeArgentMultisigFixture();
    const messages: unknown[] = [];
    const client = createMultisigClient({
      async sendMessage(message) {
        messages.push(message);
        return (message as { type?: string }).type === "wallet.multisigs"
          ? { intents: [], multisigs: [fixture.view], ok: true }
          : { intents: [], multisig: fixture.view, ok: true };
      },
    });
    await client.loadMultisigs(true);
    await client.refreshMultisig(fixture.record.id);
    expect(messages).toEqual([
      { cached: true, type: "wallet.multisigs" },
      { multisigId: fixture.record.id, type: "wallet.refreshMultisig" },
    ]);
  });

  test("bypasses an ambient authority cache for signing-critical views", async () => {
    const fixture = await makeArgentMultisigFixture();
    let requests = 0;
    const client = createMultisigClient({
      async sendMessage() {
        requests += 1;
        return { intents: [], multisig: fixture.view, ok: true };
      },
    });

    await client.refreshMultisig(fixture.record.id);
    await client.refreshMultisig(fixture.record.id);
    await client.refreshMultisig(fixture.record.id, true);

    expect(requests).toBe(2);
  });

  test("renameMultisig sends a trimmed name and omits it when the field is empty", async () => {
    const sent: unknown[] = [];
    const client = createMultisigClient({
      async sendMessage(message) {
        sent.push(message);
        return { ok: true };
      },
    });

    await client.renameMultisig("SN_MAIN:0x1", "  Treasury  ");
    await client.renameMultisig("SN_MAIN:0x1", "   ");

    expect(sent).toEqual([
      { multisigId: "SN_MAIN:0x1", name: "Treasury", type: "wallet.renameMultisig" },
      { multisigId: "SN_MAIN:0x1", type: "wallet.renameMultisig" },
    ]);
  });

  test("renameMultisig rejects an unusable reply with the save fallback", async () => {
    const client = createMultisigClient({
      async sendMessage() {
        return { unexpected: true };
      },
    });

    await expect(client.renameMultisig("SN_MAIN:0x1", "Treasury")).rejects.toThrow(
      "rename multisig failed",
    );
  });
});
