/**
 * A broadcast intent is authority over its exact prepared hash, not over a
 * full set of locally collected signatures. A co-signer can complete that
 * hash elsewhere. A different hash, a dropped fragment, or a jump from
 * `collecting` straight to `accepted` is still refused.
 */
import { describe, expect, test } from "bun:test";
import {
  type ArgentMultisigRecord,
  type ArgentMultisigSigningIntent,
  argentMultisigIntentId,
  isArgentMultisigSigningIntent,
  memoryMultisigStore,
  staleArgentMultisigIntent,
} from "@bramble/multisig/repository";
import {
  ARGENT_MULTISIG_CONTRACT,
  argentMultisigAddress,
  argentSignerGuid,
} from "@bramble/starknet/account-contracts";
import { prepareArgentMultisigInvokeV3 } from "@bramble/starknet/multisig-invoke";
import { ec, RpcProvider } from "starknet";

const PRIVATE_A = "0x123";
const PUBLIC_A = `0x${ec.starkCurve.getStarkKey(PRIVATE_A).replace(/^0x/, "")}`;
const PUBLIC_B = `0x${ec.starkCurve.getStarkKey("0x456").replace(/^0x/, "")}`;
const CONFIG = {
  signerPublicKeys: [PUBLIC_A, PUBLIC_B].sort((left, right) =>
    BigInt(argentSignerGuid(left)) < BigInt(argentSignerGuid(right)) ? -1 : 1,
  ),
  threshold: 2,
};
const ADDRESS = argentMultisigAddress(CONFIG, "0x0");
const ACCOUNT_ID = `SN_MAIN:${ADDRESS}`;
const record: ArgentMultisigRecord = {
  accountContractType: "argent-multisig",
  address: ADDRESS,
  classHash: ARGENT_MULTISIG_CONTRACT.classHash,
  currentConfig: CONFIG,
  deployment: { salt: "0x0", ...CONFIG },
  id: ACCOUNT_ID,
  networkId: "SN_MAIN",
};

const provider = new RpcProvider({ nodeUrl: "http://127.0.0.1:5050/rpc" });
provider.getChainId = async () => "0x534e5f4d41494e";
provider.getNonceForAddress = async () => "0x7";
provider.getEstimateFeeBulk = (async () => [
  {
    data_gas_consumed: 0n,
    data_gas_price: 0n,
    gas_consumed: 0n,
    gas_price: 0n,
    overall_fee: 44n,
    resourceBounds: {
      l1_data_gas: { max_amount: 1n, max_price_per_unit: 2n },
      l1_gas: { max_amount: 3n, max_price_per_unit: 4n },
      l2_gas: { max_amount: 5n, max_price_per_unit: 6n },
    },
    unit: "FRI" as const,
  },
]) as RpcProvider["getEstimateFeeBulk"];

const preparedIntent = async (): Promise<ArgentMultisigSigningIntent> => {
  const prepared = await prepareArgentMultisigInvokeV3(
    {
      account: record,
      calls: [{ calldata: ["0x1"], contractAddress: "0xdef", entrypoint: "transfer" }],
      config: CONFIG,
      rpcUrls: ["http://127.0.0.1:5050/rpc"],
    },
    () => provider,
  );
  const signature = ec.starkCurve.sign(prepared.transactionHash, PRIVATE_A);
  return {
    accountId: ACCOUNT_ID,
    configSnapshot: {
      classHash: ARGENT_MULTISIG_CONTRACT.classHash,
      signerGuids: CONFIG.signerPublicKeys.map(argentSignerGuid),
      threshold: 2,
    },
    id: argentMultisigIntentId(ACCOUNT_ID, prepared.transactionHash) ?? "",
    prepared,
    signatures: [
      {
        publicKey: PUBLIC_A,
        r: `0x${signature.r.toString(16)}`,
        s: `0x${signature.s.toString(16)}`,
      },
    ],
    state: "collecting",
    summary: "Send funds",
  };
};

const withBroadcast = (
  intent: ArgentMultisigSigningIntent,
  state: "accepted" | "submitted",
): ArgentMultisigSigningIntent => ({
  ...intent,
  broadcastTransactionHash: intent.prepared.transactionHash,
  state,
});

describe("broadcast authority of a partially signed intent", () => {
  test("accepts the exact prepared hash and refuses a different one", async () => {
    const intent = await preparedIntent();
    const submitted = withBroadcast(intent, "submitted");
    const [signature] = submitted.signatures;
    if (!signature) throw new Error("missing signature");
    const unsigned = { ...intent, signatures: [] as const };

    expect(isArgentMultisigSigningIntent(submitted)).toBe(true);
    expect(isArgentMultisigSigningIntent(withBroadcast(intent, "accepted"))).toBe(true);
    expect(
      isArgentMultisigSigningIntent({
        ...unsigned,
        broadcastTransactionHash: intent.prepared.transactionHash,
        state: "submitted",
      }),
    ).toBe(true);
    expect(isArgentMultisigSigningIntent({ ...submitted, broadcastTransactionHash: "0x1" })).toBe(
      false,
    );
    expect(isArgentMultisigSigningIntent({ ...intent, state: "submitted" })).toBe(false);
    expect(isArgentMultisigSigningIntent({ ...intent, notFoundCount: 1 })).toBe(true);
    expect(isArgentMultisigSigningIntent({ ...intent, notFoundCount: 0 })).toBe(false);
    expect(isArgentMultisigSigningIntent({ ...submitted, notFoundCount: 1 })).toBe(false);
    expect(
      isArgentMultisigSigningIntent({ ...submitted, signatures: [{ ...signature, r: "0x1" }] }),
    ).toBe(false);
  });

  test("moves collecting to submitted, then accepted, and nowhere else", async () => {
    const intent = await preparedIntent();
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);
    expect(await registry.upsertIntent(intent)).toBe("stored");

    expect(await registry.upsertIntent(withBroadcast(intent, "accepted"))).toBe("conflict");
    expect(await registry.upsertIntent(withBroadcast(intent, "submitted"))).toBe("stored");
    expect(await registry.upsertIntent(withBroadcast(intent, "accepted"))).toBe("stored");
    expect(await registry.upsertIntent(intent)).toBe("conflict");
    expect(
      await registry.upsertIntent({ ...withBroadcast(intent, "submitted"), signatures: [] }),
    ).toBe("conflict");
  });

  test("records an unsigned intent submitted only with its own hash", async () => {
    const intent = await preparedIntent();
    const unsigned = { ...intent, signatures: [] };
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);

    expect(await registry.upsertIntent(unsigned)).toBe("stored");
    expect(await registry.upsertIntent(withBroadcast(unsigned, "submitted"))).toBe("stored");
    expect(
      await registry.upsertIntent({
        ...withBroadcast(unsigned, "submitted"),
        broadcastTransactionHash: "0x2",
      }),
    ).toBe("invalid");
  });

  test("counts not-found reads upward and drops the tally when the intent settles", async () => {
    const intent = await preparedIntent();
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);
    expect(await registry.upsertIntent(intent)).toBe("stored");
    expect(await registry.upsertIntent({ ...intent, notFoundCount: 1 })).toBe("stored");
    expect(await registry.upsertIntent({ ...intent, notFoundCount: 2 })).toBe("stored");
    expect(await registry.upsertIntent({ ...intent, notFoundCount: 1 })).toBe("conflict");
    expect(await registry.upsertIntent(withBroadcast(intent, "submitted"))).toBe("stored");
  });

  test("a stale mark drops a not-found tally so the intent can be stored", async () => {
    const intent = await preparedIntent();
    const open = { ...intent, notFoundCount: 1 };
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);
    expect(await registry.upsertIntent(open)).toBe("stored");

    const stale = staleArgentMultisigIntent(open, "config");
    expect(stale).toMatchObject({ staleReason: "config", state: "stale" });
    expect(isArgentMultisigSigningIntent({ ...stale, notFoundCount: 1 })).toBe(false);
    expect(await registry.upsertIntent(stale)).toBe("stored");
    expect((await registry.getIntent(open.id))?.notFoundCount).toBeUndefined();
  });

  test("any writer that moves a counted intent on drops the tally", async () => {
    const counted = { ...(await preparedIntent()), notFoundCount: 1 };
    const registry = memoryMultisigStore();
    await registry.upsertMultisig(record);
    expect(await registry.upsertIntent(counted)).toBe("stored");

    expect(await registry.upsertIntent(withBroadcast(counted, "submitted"))).toBe("stored");
    expect((await registry.getIntent(counted.id))?.notFoundCount).toBeUndefined();
  });
});
