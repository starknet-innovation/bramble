/**
 * Who set up privacy for an account (wallet-core A5): the extension's `isForeignStrk20Registration`
 * over field elements, and `strk20RegistrationBlock` with the pool's `get_public_key` read through
 * the runtime's own `readStrk20PublicKey` against a recording `fetch` stub. Nothing reaches a
 * network. The account and both viewing public keys are parity accounts 0 and 1, derived from the
 * published parity phrase, so every value is public by construction.
 */

import { readStrk20PublicKey } from "@bramble/privacy/official-sdk-values";
import { defaultWalletPreferences } from "@bramble/settings/preferences";
import { createRpcProvider, resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { account as testAccount } from "@bramble/testkit/sidepanel";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import {
  PRIVACY_OTHER_WALLET_ACTION,
  PRIVACY_REGISTRATION_UNCHECKED,
} from "@bramble/wallet-protocol/privacy-blocker";
import type { WalletStatusReader } from "../apps/extension/src/background/accounts/wallet-reader";
import {
  clearStrk20PoolKeyCache,
  isForeignStrk20Registration,
  strk20RegistrationBlock,
} from "../apps/extension/src/background/privacy/strk20-registration-owner";

type ViewingAccount = { readonly address: string; readonly viewingPublicKey: string };

const RPC_URL = STARKNET_NETWORKS.SN_MAIN.rpcUrls[0] ?? "";

/** The pool's reply to `get_public_key`, or a reply it cannot be read from. */
const reply = (result: unknown): string => JSON.stringify({ id: 0, jsonrpc: "2.0", result });

/**
 * `strk20RegistrationBlock` for account 0 over one scripted pool reply. `derivation` is whether
 * this wallet's own viewing public key could be derived. Returns the block (null when clear) and
 * the `starknet_call` params the read sent.
 */
const block = async (own: ViewingAccount, poolReply: string, derivation: "ok" | "fails") => {
  clearStrk20PoolKeyCache();
  resetRpcEndpointCooldownsForTests();
  const calls: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
      readonly id: number;
      readonly method: string;
      readonly params: unknown;
    };
    calls.push({ method: body.method, params: body.params });
    return new Response(poolReply.replace('"id":0', `"id":${body.id}`), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    });
  }) as typeof fetch;
  try {
    const result = await strk20RegistrationBlock({
      account: { ...testAccount, address: own.address, id: `SN_MAIN:${own.address}` },
      passphrase: "parity password",
      preferences: defaultWalletPreferences(),
      readRegistered: ({ address, poolAddress, rpcUrls }) =>
        readStrk20PublicKey(createRpcProvider, rpcUrls, poolAddress, address, async () => {}),
      rpcUrls: [RPC_URL],
      wallet: {
        previewStoredStrk20ViewingPublicKey: async () => {
          if (derivation === "fails") throw new Error("vault locked");
          return own.viewingPublicKey;
        },
      } as unknown as WalletStatusReader,
    });
    return { block: result, calls };
  } finally {
    globalThis.fetch = original;
    clearStrk20PoolKeyCache();
  }
};

/** The registration rows, from parity accounts 0 (this wallet) and 1 (another wallet). */
export const computeRegistration = async (accounts: readonly ViewingAccount[]) => {
  const [own, other] = accounts;
  if (!own || !other) throw new Error("two parity accounts are needed");
  const ownKey = own.viewingPublicKey;
  const padded = `0x${ownKey.slice(2).padStart(64, "0")}`;
  const foreign = [
    { case: "zero", registered: "0x0" },
    { case: "own", registered: ownKey },
    { case: "own-padded", registered: padded },
    { case: "foreign", registered: other.viewingPublicKey },
  ].map((row) => ({
    ...row,
    foreign: isForeignStrk20Registration(row.registered, ownKey),
    own: ownKey,
  }));
  const scripted = [
    { case: "zero", derivation: "ok", reply: reply(["0x0"]) },
    { case: "own", derivation: "ok", reply: reply([ownKey]) },
    { case: "foreign", derivation: "ok", reply: reply([other.viewingPublicKey]) },
    { case: "unreadable-empty", derivation: "ok", reply: reply([]) },
    { case: "unreadable-not-felt", derivation: "ok", reply: reply(["0xzz"]) },
    { case: "derivation-fails", derivation: "fails", reply: reply([other.viewingPublicKey]) },
  ] as const;
  const blocks = [];
  for (const row of scripted) {
    const { block: answer, calls } = await block(own, row.reply, row.derivation);
    blocks.push({ ...row, block: answer, calls });
  }
  return {
    address: own.address,
    blocks,
    foreign,
    texts: { otherWallet: PRIVACY_OTHER_WALLET_ACTION, unchecked: PRIVACY_REGISTRATION_UNCHECKED },
  };
};
