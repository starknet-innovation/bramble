/**
 * The `signability` block of the account-recovery fixture: the background's
 * `wallet.accountSignability` handler (`handleAccountSignability`, the Home read-only flag's
 * verdict) for the phrase's Ready, Braavos and OpenZeppelin accounts 0, over a chain per case:
 * every read-only reason, every recovery stage, undeployed accounts, and failed reads (which
 * answer signable, or drop only the recovery state). Each request is recorded in order with the
 * reply fed; the production reads run over the canned node.
 */
import { BRAAVOS_BASE_CLASS_HASH } from "@bramble/wallet-model/account-families";
import type { AccountRef } from "@bramble/wallet-model/accounts";
import { handleAccountSignability } from "../../apps/extension/src/background/accounts/account-signability";
import { escapes, readyChain } from "./argent";
import { braavosChain, signers } from "./braavos";
import {
  bench,
  type Chain,
  CONTRACT_ERROR,
  NOW_SECONDS,
  phraseAccount,
  plain,
  settled,
  walletDeps,
} from "./node";

const hex = (value: number): string => `0x${value.toString(16)}`;
const READY_AT = NOW_SECONDS - 3_600;

type Case = {
  readonly name: string;
  readonly family: "argent" | "braavos" | "openzeppelin";
  readonly chain: (account: AccountRef) => Chain;
  /** The class the vault records (Braavos's base class for an old account). */
  readonly recordClass?: string;
};

const argent = (name: string, chain: (account: AccountRef) => Chain): Case => ({
  chain,
  family: "argent",
  name,
});
const braavos = (name: string, chain: (account: AccountRef) => Chain): Case => ({
  chain,
  family: "braavos",
  name,
});
const views = (base: (a: AccountRef) => Chain, extra: Chain["views"]) => (a: AccountRef) => {
  const chain = base(a);
  return { ...chain, views: { ...chain.views, ...extra } };
};

const CASES: readonly Case[] = [
  {
    chain: () => ({ classHash: "0x1", views: {} }),
    family: "openzeppelin",
    name: "an OpenZeppelin account signs without a read",
  },
  argent("a Ready account without a guardian signs", views(readyChain, { get_guardian: ["0x0"] })),
  argent("a guardian and no escape", readyChain),
  argent(
    "a removal in its waiting period",
    views(readyChain, { get_escape_and_status: escapes.removal(READY_AT, 1) }),
  ),
  argent(
    "a removal ready to complete",
    views(readyChain, { get_escape_and_status: escapes.removal(READY_AT, 2) }),
  ),
  argent(
    "an expired removal",
    views(readyChain, { get_escape_and_status: escapes.removal(READY_AT, 3) }),
  ),
  argent(
    "a pending owner escape",
    views(readyChain, { get_escape_and_status: escapes.ownerEscape(READY_AT, 1) }),
  ),
  argent(
    "a ready guardian change",
    views(readyChain, { get_escape_and_status: escapes.guardianChange(READY_AT, 2) }),
  ),
  argent(
    "a backup guardian outranks a ready removal",
    views(readyChain, {
      get_escape_and_status: escapes.removal(READY_AT, 2),
      get_guardian_backup: ["0x7b"],
    }),
  ),
  argent(
    "an unreadable backup guardian",
    views(readyChain, { get_guardian_backup: { error: CONTRACT_ERROR } }),
  ),
  argent("an unreachable backup guardian read drops the recovery state", (a) => ({
    ...readyChain(a),
    transport: ["get_guardian_backup"],
  })),
  argent(
    "an unreadable escape drops the recovery state",
    views(readyChain, { get_escape_and_status: { error: CONTRACT_ERROR } }),
  ),
  argent(
    "an unrecognised escape drops the recovery state",
    views(readyChain, { get_escape_and_status: [hex(READY_AT), "0x1", "0x1", "0x9"] }),
  ),
  argent("another owner", views(readyChain, { get_owner: ["0x1234"] })),
  argent("an owner that is not a Stark key", views(readyChain, { get_owner_type: ["0x1"] })),
  argent("an unknown class", (a) => ({ ...readyChain(a), classHash: "0x1234" })),
  argent("an undeployed Ready account signs", (a) => ({ ...readyChain(a), classHash: null })),
  argent("a failed deployment read signs", (a) => ({
    ...readyChain(a),
    transport: ["starknet_getClassHashAt"],
  })),
  argent(
    "a failed guardian read signs",
    views(readyChain, { get_guardian: { error: CONTRACT_ERROR } }),
  ),
  braavos("a Braavos account without 2FA signs", (a) =>
    braavosChain(a, { get_signers: signers([a.publicKeyX], 0) }),
  ),
  braavos("a 2FA signer and nothing pending", (a) => ({
    ...braavosChain(a),
    views: { ...braavosChain(a).views, get_signers: signers([a.publicKeyX], 1) },
  })),
  braavos(
    "a zero delay reads as the default",
    views(braavosChain, { get_execution_time_delay: ["0x0"] }),
  ),
  braavos(
    "a removal pending",
    views(braavosChain, { get_deferred_remove_signers: [hex(NOW_SECONDS + 600), "0x0", "0x0"] }),
  ),
  braavos(
    "a removal that has taken effect signs",
    views(braavosChain, { get_deferred_remove_signers: [hex(NOW_SECONDS - 600), "0x0", "0x0"] }),
  ),
  braavos(
    "an unreadable delay drops the recovery state",
    views(braavosChain, { get_execution_time_delay: { error: CONTRACT_ERROR } }),
  ),
  braavos("another first signer", views(braavosChain, { get_signers: signers(["0x1234"], 1) })),
  braavos("an unknown class", (a) => ({ ...braavosChain(a), classHash: "0x1234" })),
  braavos("an undeployed Braavos account", (a) => ({ ...braavosChain(a), classHash: null })),
  {
    chain: (a) => ({ ...braavosChain(a), classHash: null }),
    family: "braavos",
    name: "an undeployed Braavos account on the base class",
    recordClass: BRAAVOS_BASE_CLASS_HASH,
  },
];

/** Every signability case, in order. */
export const computeSignability = async (): Promise<readonly object[]> => {
  const out = [];
  for (const item of CASES) {
    const { account, privateKey } = await phraseAccount(item.family, item.recordClass);
    const chain = item.chain(account);
    const b = await bench(account, privateKey, chain);
    const { deps } = await walletDeps(b, account);
    const outcome = await settled(() =>
      handleAccountSignability(deps, { type: "wallet.accountSignability" }),
    );
    // A request whose fetch failed is not in `requests`; `transport` names it.
    out.push({
      account: plain(account),
      name: item.name,
      requests: b.take(),
      transport: chain.transport ?? [],
      ...outcome,
    });
  }
  return out;
};
