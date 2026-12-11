/**
 * The multisig half of `mobile-strk20-typed-relay.ts`: a relay round through the background
 * router (the `kind: "relay"` invite as published, a co-owner's import, card, signature and
 * returned invite, the merge and the aggregate submit), a signer rotation before signing, the
 * co-owner packages the sync keeps or refuses, and the invite fragment and merge rules on their
 * own. Also the outside-execution helpers both halves build typed data with.
 */
import {
  MULTISIG_STRK20_AUTHORIZATION_IDENTIFIER,
  type MultisigStrk20RelayRequest,
  withMultisigStrk20RelayFragment,
} from "@bramble/privacy/multisig-strk20";
import {
  isMultisigStrk20RelayInvite,
  type MultisigStrk20RelayInvite,
  multisigStrk20RelayInviteFrom,
  withMultisigStrk20RelayInviteFragment,
} from "@bramble/privacy/multisig-strk20-relay-invite";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import {
  type Call,
  num,
  OutsideExecutionVersion,
  outsideExecution,
  type TypedData,
  typedData,
} from "starknet";
import { mergedMultisigStrk20Invite } from "../packages/features/privacy/src/multisig/store-rows";
import { signAs } from "./mobile-multisig-transactions";
import { makeTeam, plain, shareKey, step, type Team } from "./mobile-strk20-multisig-steps";
import {
  CHAIN_ID,
  FEE_RECIPIENT,
  NOW_SECONDS,
  type Parties,
  POOL,
  POOL_FEE,
  STRK,
} from "./mobile-strk20-multisig-wallet";

export const E18 = 10n ** 18n;
export const SEPOLIA = STARKNET_NETWORKS.SN_SEPOLIA.chainId;

const SIGN = "wallet.signArgentMultisigStrk20Authorization";
const SHARE = "wallet.shareArgentMultisigStrk20Authorization";
const SUBMIT = "wallet.submitArgentMultisigStrk20Relay";
const PANEL = "wallet.argentMultisigStrk20Panel";

export type Outside = {
  readonly calls: readonly Call[];
  readonly caller?: string;
  readonly chainId?: string;
  readonly executeBefore?: number;
  readonly version?: "1" | "2";
};

/** `outsideExecution.getTypedData`, as a paymaster builds the public approvals' execution. */
export const outside = (input: Outside): TypedData =>
  outsideExecution.getTypedData(
    input.chainId ?? CHAIN_ID,
    {
      caller: input.caller ?? FEE_RECIPIENT,
      execute_after: "0x1",
      execute_before: num.toHex(input.executeBefore ?? NOW_SECONDS + 600),
    },
    "0x5",
    [...input.calls],
    input.version === "1" ? OutsideExecutionVersion.V1 : OutsideExecutionVersion.V2,
  );

export const approve = (token: string, spender: string, amount: bigint): Call => ({
  calldata: [spender, num.toHex(amount), "0x0"],
  contractAddress: token,
  entrypoint: "approve",
});

/** The relay row `freezeRelay` writes for an `invoke_and_apply_action` plan. */
const typedRelay = (parties: Parties, typed: TypedData): MultisigStrk20RelayRequest => {
  const messageHash = num.toHex(typedData.getMessageHash(typed, parties.record.address));
  const message = typed.message as Record<string, unknown>;
  return {
    accountAddress: parties.record.address,
    accountId: parties.record.id,
    authorization: {
      caller: FEE_RECIPIENT,
      executeAfter: "0x1",
      executeBefore: String(message["Execute Before"]),
      publicCallCount: 1,
    },
    call: {
      calldata: ["0x1", "0x0", "0x5101", "0x1", "0x1", "0x1"],
      contractAddress: POOL,
      entrypoint: "apply_actions",
    },
    feeAction: {
      amount: num.toHex(POOL_FEE),
      recipient: FEE_RECIPIENT,
      token: STRK,
      type: "withdraw",
    },
    fragments: [],
    id: `${parties.record.id}:${messageHash}`,
    messageHash,
    proof: {
      data: "cHJvb2Y=",
      output: ["0x55"],
      proof_facts: ["0x1", "0x2", "0x3", "0x4", "0x6acfc0", "0x6", "0x7", "0x1", "0xabc"],
    },
    request: { amount: num.toHex(E18), kind: "transfer", recipient: "0x5ec0e7", token: STRK },
    signerPublicKeys: parties.current.signerPublicKeys,
    state: "collecting",
    summary: "Transfer from this multisig's private balance",
    threshold: parties.current.threshold,
    typedData: typed,
  };
};

const honestRelayTyped = () => outside({ calls: [approve(STRK, POOL, E18)] });

const signers = (parties: Parties) => {
  const [a, b, , , outsider] = parties.signers;
  if (!a || !b || !outsider) throw new Error("parity signers missing");
  return { a, b, outsider };
};

const fragmentOf = async (signer: { publicKey: string }, hash: string) => ({
  ...(await signAs(signer as never, hash)),
  publicKey: signer.publicKey,
});

// A holds the relay, signed by its own signer, and shares the invite.
const proposed = async (parties: Parties, typed = honestRelayTyped()) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  const relay = typedRelay(parties, typed);
  const own = await fragmentOf(signers(parties).a, relay.messageHash ?? "");
  const collecting = withMultisigStrk20RelayFragment(relay, own);
  if (!collecting) throw new Error("own relay fragment refused");
  const upserted = await team.A.store.upsertRelay(collecting);
  return { collecting, own, relay, team, upserted };
};

const panel = (team: Team, wallet: Team["A"]) => wallet.send({ multisigId: team.id, type: PANEL });

/** The whole round: share, import, card, sign, return, merge, submit. */
export const relayRound = async (parties: Parties) => {
  const { collecting, team, upserted } = await proposed(parties);
  const id = collecting.id;
  const panelA = await panel(team, team.A);
  const shared = await team.A.send({ id, type: SHARE });
  const invite = team.wraps.at(-1);
  const imported = await team.sync(team.B);
  const received = plain(await team.B.store.getInvite(id));
  const panelB = await panel(team, team.B);
  const signed = await team.B.send({ id, type: SIGN });
  const signedInvite = plain(await team.B.store.getInvite(id));
  const signedAgain = await team.B.send({ id, type: SIGN });
  const returned = await team.B.send({ id, type: SHARE });
  const returnedInvite = team.wraps.at(-1);
  const merged = await team.sync(team.A);
  const ready = plain(await team.A.store.getRelay(id));
  const panelAfter = await panel(team, team.A);
  const submitted = await step(team, () => team.A.send({ id, type: SUBMIT }));
  return [
    { case: "relay-proposed", panel: panelA, relay: plain(collecting), upserted },
    { case: "relay-invite-shared", invite, received, imported, panel: panelB, shared },
    {
      case: "relay-invite-signed",
      returned,
      returnedInvite,
      signed,
      signedAgain,
      signedInvite,
    },
    { case: "relay-merged-ready", merged, panel: panelAfter, ready },
    {
      case: "relay-submit-aggregate",
      ...submitted,
      relayAfter: plain(await team.A.store.getRelay(id)),
    },
  ];
};

/** B imported the invite, then the chain's signer set rotated before B signed. */
export const rotatedBeforeSigning = async (parties: Parties) => {
  const { collecting, team } = await proposed(parties);
  await team.A.send({ id: collecting.id, type: SHARE });
  await team.sync(team.B);
  const [, , third, fourth] = parties.signers;
  if (!third || !fourth) throw new Error("parity signers missing");
  const rotated = parties.current.signerPublicKeys.map((key) =>
    key === third.publicKey ? fourth.publicKey : key,
  );
  const current = parties.current;
  team.chain.signerPublicKeys = rotated;
  await team.B.multisigStore.updateCurrentConfig(team.id, current, {
    signerPublicKeys: rotated,
    threshold: current.threshold,
  });
  const signed = await team.B.send({ id: collecting.id, type: SIGN });
  return {
    case: "relay-sign-after-rotation",
    chain: { signerPublicKeys: rotated },
    invite: plain(await team.B.store.getInvite(collecting.id)),
    signed,
  };
};

type InviteRecord = MultisigStrk20RelayInvite & Record<string, unknown>;

const inviteFor = (relay: MultisigStrk20RelayRequest, fragments: unknown[]): InviteRecord => {
  const invite = multisigStrk20RelayInviteFrom({ ...relay, fragments: [] });
  if (!invite) throw new Error("no invite");
  return { ...invite, fragments: fragments as never } as InviteRecord;
};

const rehashed = (parties: Parties, typed: TypedData, base: MultisigStrk20RelayRequest) => {
  const messageHash = num.toHex(typedData.getMessageHash(typed, parties.record.address));
  return { ...base, id: `${parties.record.id}:${messageHash}`, messageHash, typedData: typed };
};

/** Co-owner packages B's sync keeps or refuses. */
export const importCases = async (parties: Parties) => {
  const { a, outsider } = signers(parties);
  const base = typedRelay(parties, honestRelayTyped());
  const hash = base.messageHash ?? "";
  const own = await fragmentOf(a, hash);
  const reordered = (() => {
    const typed = honestRelayTyped();
    const { types, primaryType, domain, message } = typed;
    return { domain, message, primaryType, types } as TypedData;
  })();
  const signedRehash = async (typed: TypedData) => {
    const next = rehashed(parties, typed, base);
    return inviteFor(next, [await fragmentOf(a, next.messageHash)]);
  };
  const tampered = (() => {
    const typed = honestRelayTyped();
    const message = typed.message as Record<string, unknown>;
    const calls = message["Calls"] as Record<string, unknown>[];
    const call = calls[0] ?? {};
    const calldata = call["Calldata"] as string[];
    return {
      ...typed,
      message: {
        ...message,
        Calls: [{ ...call, Calldata: [calldata[0], num.toHex(2n * E18), "0x0"] }],
      },
    } as TypedData;
  })();
  const cases: [string, unknown][] = [
    ["import-invite-valid", inviteFor(base, [own])],
    ["import-invite-unsigned", inviteFor(base, [])],
    ["import-invite-tampered-typed-data", { ...inviteFor(base, [own]), typedData: tampered }],
    [
      "import-invite-wrong-chain",
      await signedRehash(outside({ calls: [approve(STRK, POOL, E18)], chainId: SEPOLIA })),
    ],
    [
      "import-invite-expired",
      await signedRehash(
        outside({ calls: [approve(STRK, POOL, E18)], executeBefore: NOW_SECONDS - 1 }),
      ),
    ],
    [
      "import-invite-other-spender",
      await signedRehash(outside({ calls: [approve(STRK, "0xbad", E18)] })),
    ],
    ["import-invite-duplicate-fragment", inviteFor(base, [own, own])],
    ["import-invite-stranger-fragment", inviteFor(base, [await fragmentOf(outsider, hash)])],
    ["import-invite-with-proof", { ...inviteFor(base, [own]), proof: base.proof }],
    ["import-invite-bad-id", { ...inviteFor(base, [own]), id: `${parties.record.id}:0x1` }],
    ["import-invite-other-threshold", { ...inviteFor(base, [own]), threshold: 1 }],
    ["import-invite-relabelled", { ...inviteFor(base, [own]), summary: "Something else" }],
  ];
  const rows = [];
  for (const [name, invite] of cases) {
    const team = await makeTeam(parties);
    await shareKey(team);
    const content = { invite, kind: "relay", version: 1 };
    await team.deliver(content, MULTISIG_STRK20_AUTHORIZATION_IDENTIFIER);
    const synced = await team.sync(team.B);
    const id = (invite as { id: string }).id;
    rows.push({
      case: name,
      package: content,
      stored: plain(await team.B.store.getInvite(id)),
      synced,
      valid: isMultisigStrk20RelayInvite(invite),
    });
  }
  // The same invite twice, the second with its typed data's keys in another order: one hash,
  // but `mergedMultisigStrk20Invite` compares the JSON text, so the second is a conflict.
  const team = await makeTeam(parties);
  await shareKey(team);
  const first = { invite: inviteFor(base, [own]), kind: "relay", version: 1 };
  const second = {
    invite: { ...inviteFor(base, [own]), typedData: reordered },
    kind: "relay",
    version: 1,
  };
  await team.deliver(first, MULTISIG_STRK20_AUTHORIZATION_IDENTIFIER);
  await team.sync(team.B);
  await team.deliver(second, MULTISIG_STRK20_AUTHORIZATION_IDENTIFIER);
  const synced = await team.sync(team.B);
  rows.push({
    case: "import-invite-reordered-conflict",
    first,
    second,
    stored: plain(await team.B.store.getInvite(base.id)),
    synced,
  });
  return rows;
};

/** The invite fragment and merge rules on their own. */
export const fragmentCases = async (parties: Parties) => {
  const { a, b, outsider } = signers(parties);
  const base = typedRelay(parties, honestRelayTyped());
  const hash = base.messageHash ?? "";
  const own = await fragmentOf(a, hash);
  const theirs = await fragmentOf(b, hash);
  const stranger = await fragmentOf(outsider, hash);
  const empty = inviteFor(base, []);
  const mine = inviteFor(base, [own]);
  const yours = inviteFor(base, [theirs]);
  const reordered = {
    ...mine,
    typedData: (({ types, primaryType, domain, message }) => ({
      domain,
      message,
      primaryType,
      types,
    }))(mine.typedData),
  } as InviteRecord;
  return {
    case: "invite-fragments",
    fragments: { cosigner: theirs, own, stranger },
    added: {
      cosigner: plain(withMultisigStrk20RelayInviteFragment(mine, theirs)),
      own: plain(withMultisigStrk20RelayInviteFragment(empty, own)),
      repeated: plain(withMultisigStrk20RelayInviteFragment(mine, own)),
      stranger: plain(withMultisigStrk20RelayInviteFragment(mine, stranger)),
      wrongHash: plain(withMultisigStrk20RelayInviteFragment(empty, await fragmentOf(a, "0x1234"))),
    },
    invites: { empty, mine, reordered, yours },
    merged: {
      conflict: plain(mergedMultisigStrk20Invite(mine, reordered)),
      distinct: plain(mergedMultisigStrk20Invite(mine, yours)),
      duplicate: plain(mergedMultisigStrk20Invite(mine, mine)),
      reversed: plain(mergedMultisigStrk20Invite(yours, mine)),
    },
    valid: {
      reversedOrder: isMultisigStrk20RelayInvite({ ...mine, fragments: [theirs, own] }),
      sortedPair: isMultisigStrk20RelayInvite({ ...mine, fragments: [own, theirs] }),
    },
  };
};
