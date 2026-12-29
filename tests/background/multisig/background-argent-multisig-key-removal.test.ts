/**
 * Removing a multisig deletes its STRK20 viewing key, which comes from a
 * throwaway phrase and can never be derived again. Removal asks first, and the
 * one confirmation names everything else that goes with the key.
 */
import { describe, expect, test } from "bun:test";
import { argentMultisigOperationId } from "@bramble/multisig/repository";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import {
  HARNESS_MULTISIG,
  HARNESS_MULTISIG_ID,
  type MultisigHarnessOptions,
  makeMultisigHarness,
  harnessExtensionSender as sender,
} from "../../support/multisig-harness";
import { multisigStrk20WalletMethods } from "../../support/multisig-strk20-wallet";

const KEY = "confirm removal of an Argent multisig and its STRK20 viewing key";
const KEY_AND_HISTORY =
  "confirm removal of an Argent multisig, its STRK20 viewing key and terminal history";
const KEY_AND_UNDEPLOYED =
  "confirm removal of an undeployed Argent multisig and its STRK20 viewing key";

// A pool this build does not configure: a key under any pool counts.
const keyFor = (multisigId: string) => ({
  chainId: STARKNET_NETWORKS.SN_MAIN.chainId,
  multisigId,
  poolAddress: "0x456",
});

const setup = async (
  options: MultisigHarnessOptions,
  { keys = multisigStrk20WalletMethods(), multisigId = HARNESS_MULTISIG_ID } = {},
) => {
  const harness = await makeMultisigHarness({ ...options, strk20Wallet: keys });
  await keys.createMultisigStrk20Key(keyFor(multisigId));
  const remove = (confirmed = false) =>
    harness.handler(
      {
        ...(confirmed ? { confirmHistoryRemoval: true } : {}),
        multisigId: HARNESS_MULTISIG_ID,
        type: "wallet.removeMultisig",
      },
      sender,
    );
  return { harness, keys, remove };
};

describe("removing a multisig whose viewing key this wallet holds", () => {
  for (const [name, options, reason] of [
    ["deployed", { deploymentStatus: true }, KEY],
    ["undeployed", { deploymentStatus: false }, KEY_AND_UNDEPLOYED],
  ] as const) {
    test(`asks first when it is ${name}, changes nothing, then removes both`, async () => {
      const { harness, keys, remove } = await setup(options);
      expect(await remove()).toEqual({ error: reason });
      expect(await harness.multisigStore.listMultisigs()).toHaveLength(1);
      expect(await keys.multisigStrk20KeyStatus(keyFor(HARNESS_MULTISIG_ID))).toBe("held");

      expect(await remove(true)).toEqual({ ok: true });
      expect(await harness.multisigStore.listMultisigs()).toEqual([]);
      expect(await keys.multisigStrk20KeyStatus(keyFor(HARNESS_MULTISIG_ID))).toBe("absent");
    });
  }

  test("names the history that goes with the key", async () => {
    const { harness, remove } = await setup({ deploymentStatus: true });
    const id = argentMultisigOperationId("deploy", HARNESS_MULTISIG_ID, HARNESS_MULTISIG);
    if (!id) throw new Error("missing operation id");
    const claim = await harness.multisigStore.claimOperation({
      accountId: HARNESS_MULTISIG_ID,
      id,
      kind: "deploy",
      target: HARNESS_MULTISIG,
    });
    expect(claim).toBe("claimed");
    await harness.multisigStore.setOperationHash(id, "0x7cd");
    expect(await remove()).toEqual({ error: KEY_AND_HISTORY });
  });

  test("asks nothing for another multisig's key", async () => {
    const { remove } = await setup({ deploymentStatus: true }, { multisigId: "SN_MAIN:0xabc" });
    expect(await remove()).toEqual({ ok: true });
  });

  test("removes nothing when the vault cannot say whether a key is held", async () => {
    const keys = {
      ...multisigStrk20WalletMethods(),
      holdsMultisigStrk20Key: async (): Promise<boolean> => {
        throw new Error("vault unreadable");
      },
    };
    const { harness, remove } = await setup({ deploymentStatus: true }, { keys });
    expect(await remove().catch((error: unknown) => error)).not.toEqual({ ok: true });
    expect(await harness.multisigStore.listMultisigs()).toHaveLength(1);
    expect(await keys.multisigStrk20KeyStatus(keyFor(HARNESS_MULTISIG_ID))).toBe("held");
  });
});
