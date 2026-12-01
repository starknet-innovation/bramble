/**
 * A lookalike spender (#1038) is refused at the point of signing, not only
 * flagged. Both routes queue it Deny-only (Sherlock 140), so the answer on
 * arrival cannot reveal the trusted set; a forced approval must still be
 * refused before a key is used or anything is submitted.
 *
 * - The dapp invoke route: an ERC20 `approve` to a twin of the user's other
 *   vault account.
 * - The SNIP-9 OutsideExecution sign route (#1067): the same grant inside
 *   signed calls the site could submit later with no second prompt.
 */
import { describe, expect, test } from "bun:test";
import { createPreferencesStore } from "@bramble/settings/preferences";
import { createMemoryStore } from "@bramble/store/kv";
import { memoryActivityLog } from "@bramble/transactions/activity";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { constants, outsideExecution } from "starknet";
import { setApprovalNotifier } from "../../../apps/extension/src/background/approvals/approval-notifier";
import { createMessageHandler } from "../../../apps/extension/src/background/routing/messages";
import type { RuntimeSender } from "../../../apps/extension/src/background/routing/senders";
import type { RuntimeRpc } from "../../../apps/extension/src/background/runtime/runtime-rpc";
import { createUnlockSession } from "../../../apps/extension/src/background/runtime/session";
import { chromiumExtension } from "../../support/background-wallet-stub";
import { flushHeld, waitForPendingApprovals } from "../../support/held";

const PASSPHRASE = "correct horse battery staple";
const ORIGIN = "https://dapp.example";
const ETH = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const account: AccountRef = {
  accountContractType: "openzeppelin",
  address: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
  classHash: "0x2234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
  derivation: { accountIndex: 0, addressIndex: 0, kind: "starknet-bip44" },
  id: "SN_MAIN:0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
  networkId: "SN_MAIN",
  publicKeyX: "0x3234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
  publicKeyY: "0x4234567890abcdef1234567890abcdef1234567890abcdef1234567890abcde",
};
// The user's second vault account and a different address sharing its window.
const SECOND: AccountRef = {
  ...account,
  address: "0x07aa11111111111111111111111111111111111111111111111111111111c0de",
  id: "SN_MAIN:0x07aa11111111111111111111111111111111111111111111111111111111c0de",
};
const SECOND_TWIN = "0x07aa12222222222222222222222222222222222222222222222222222222c0de";

const content: RuntimeSender = { id: "ext", url: `${ORIGIN}/swap` };
const page: RuntimeSender = { id: "ext", url: "chrome-extension://ext/sidepanel.html" };

let signed = 0;
let submitted = 0;
const wallet = {
  async getGrantedAccounts() {
    return [account];
  },
  async readVault() {
    return {
      accounts: [account, SECOND],
      accountSecrets: [],
      activeAccountId: account.id,
      importedSeeds: [],
      mnemonic: null,
      originGrants: [{ accountIds: [account.id], origin: ORIGIN }],
      schemaVersion: 10 as const,
      signingKeys: [{ accountId: account.id, privateKey: "0x7e5" }],
    };
  },
  async signHash() {
    signed += 1;
    return { publicKey: account.publicKeyX, r: "0x1", s: "0x2" };
  },
  async status() {
    return {
      accountCount: 2,
      activeAccountId: account.id,
      hasVault: true,
      locked: false,
      ready: true,
    };
  },
};

const rpc = {
  async estimateInvokeFee() {
    return { overallFee: "1", unit: "FRI" as const };
  },
  async getDeploymentStatus() {
    return true;
  },
  async getTokenBalances() {
    return [];
  },
  async submitInvokeTransaction() {
    submitted += 1;
    return { calls: [], transactionHash: "0x7cd" };
  },
} as unknown as RuntimeRpc;

const approveCall = (spender: string, amount: string) => ({
  calldata: [spender, amount, "0x0"],
  contractAddress: ETH,
  entrypoint: "approve",
});

const approveSigned = (spender: string, amount: string): unknown =>
  JSON.parse(
    JSON.stringify(
      outsideExecution.getTypedData(
        constants.StarknetChainId.SN_MAIN,
        { caller: "0x0", execute_after: 1, execute_before: 999_999_999_999 },
        1,
        [approveCall(spender, amount)],
        "2",
      ),
    ),
  );

const setup = () => {
  setApprovalNotifier(() => undefined);
  signed = 0;
  submitted = 0;
  const session = createUnlockSession();
  session.unlock(PASSPHRASE);
  return createMessageHandler(wallet as never, chromiumExtension("ext"), {
    activity: memoryActivityLog(() => 10),
    preferencesStore: createPreferencesStore({ store: createMemoryStore() }),
    runtimeRpc: rpc,
    session,
  });
};

type Queued = {
  readonly fee?: { readonly overallFee: string; readonly unit: string };
  readonly flags?: readonly { readonly code: string }[];
  readonly id: string;
};

const MIMICS = { error: expect.stringContaining("The approved address closely mimics") };

describe("a dapp approval to a lookalike spender (#1038)", () => {
  test("is queued flagged, and a forced approval is refused with nothing submitted", async () => {
    const handler = setup();
    const held = handler(
      {
        calls: [approveCall(SECOND_TWIN, "0xffffffff")],
        origin: ORIGIN,
        type: "wallet.addInvokeTransaction",
      },
      content,
    );
    let queued: Queued | undefined;
    for (let attempt = 0; attempt < 50 && !queued?.fee; attempt += 1) {
      await flushHeld();
      [queued] = await waitForPendingApprovals<Queued>(handler, page);
    }
    expect(queued?.flags?.map((flag) => flag.code)).toContain("address-poisoning");
    await expect(
      handler({ id: queued?.id, reviewedFee: queued?.fee, type: "wallet.approveOrigin" }, page),
    ).resolves.toEqual(MIMICS);
    await expect(held).resolves.toEqual(MIMICS);
    expect(submitted).toBe(0);
    expect(signed).toBe(0);
  });
});

describe("an OutsideExecution approval to a lookalike spender (#1067)", () => {
  test("is queued flagged, and approving it is refused before any key is used", async () => {
    const handler = setup();
    const held = handler(
      {
        origin: ORIGIN,
        type: "wallet.signTypedData",
        typedData: approveSigned(SECOND_TWIN, "0x5"),
      },
      content,
    );
    await flushHeld();
    const [queued] = await waitForPendingApprovals<Queued>(handler, page);
    expect(queued?.flags?.map((flag) => flag.code)).toContain("address-poisoning");
    await expect(handler({ id: queued?.id, type: "wallet.approveOrigin" }, page)).resolves.toEqual(
      MIMICS,
    );
    await expect(held).resolves.toEqual(MIMICS);
    expect(signed).toBe(0);
  });

  test("a revoke to the same lookalike is not flagged, and approving it signs", async () => {
    const handler = setup();
    const held = handler(
      {
        origin: ORIGIN,
        type: "wallet.signTypedData",
        typedData: approveSigned(SECOND_TWIN, "0x0"),
      },
      content,
    );
    await flushHeld();
    const [queued] = await waitForPendingApprovals<Queued>(handler, page);
    expect(queued?.id).toEqual(expect.any(String));
    expect(queued?.flags?.map((flag) => flag.code) ?? []).not.toContain("address-poisoning");
    await expect(
      handler({ id: queued?.id, type: "wallet.approveOrigin" }, page),
    ).resolves.toMatchObject({ ok: true });
    await expect(held).resolves.toEqual({ ok: true, signature: ["0x1", "0x2"] });
    expect(signed).toBe(1);
  });
});
