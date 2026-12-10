/**
 * Records the extension's typed-data relay authorization for wallet-core's step 4c: the
 * paymaster's `invoke_and_apply_action` quote for public approvals (`buildStrk20PaymasterPlan`,
 * accepted and refused), the signed submit body (`submitStrk20PaymasterPlan`) for a single
 * signer, the relay typed-data review (`reviewMultisigStrk20TypedData`), and a multisig's relay
 * round through the background router: the `kind: "relay"` invite as published, a co-owner's
 * import, card, signature and returned invite, the merge into the proving wallet's relay, and its
 * submit body with the threshold aggregate. Then the invite validator, fragment and merge rules
 * on their own, and the co-owner packages the sync keeps or refuses.
 *
 * Every paymaster and node reply is scripted (no network), as `mobile-strk20-multisig-wallet.ts`
 * scripts them. The extension never quotes typed data for its own multisig send or unshield (no
 * deposit approvals), so the multisig relay row is the one `freezeRelay` writes for an
 * `invoke_and_apply_action` plan, built here as `mobile-strk20-multisig-cases.ts` builds it.
 * Fixed keys (the published phrase) and a fixed clock, so every run writes the same bytes.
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
import { reviewMultisigStrk20TypedData } from "@bramble/privacy/multisig-strk20-review";
import { approveCalls, RELAY_PAYS_POOL_FEE } from "@bramble/privacy/official-sdk-values";
import { buildStrk20PaymasterPlan, submitStrk20PaymasterPlan } from "@bramble/privacy/paymaster";
import { argentAccountAddress } from "@bramble/starknet/account-contracts";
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
  PAYMASTER,
  type Parties,
  POOL,
  POOL_FEE,
  parityParties,
  STRK,
} from "./mobile-strk20-multisig-wallet";

/** The typed-data relay transcript replayed by wallet-core. */
export const STRK20_TYPED_RELAY_PATH =
  "mobile/core/tests/fixtures/extension-strk20-typed-relay.jsonl";

const E18 = 10n ** 18n;
const SEPOLIA = STARKNET_NETWORKS.SN_SEPOLIA.chainId;
const TX_HASH = "0x5e1a7ed";
const SCOPE = {
  network: STARKNET_NETWORKS.SN_MAIN.name,
  tokens: [{ address: STRK, decimals: 18, symbol: "STRK" }],
};
const SIGN = "wallet.signArgentMultisigStrk20Authorization";
const SHARE = "wallet.shareArgentMultisigStrk20Authorization";
const SUBMIT = "wallet.submitArgentMultisigStrk20Relay";
const PANEL = "wallet.argentMultisigStrk20Panel";

type Outside = {
  readonly calls: readonly Call[];
  readonly caller?: string;
  readonly chainId?: string;
  readonly executeBefore?: number;
  readonly version?: "1" | "2";
};

/** `outsideExecution.getTypedData`, as a paymaster builds the public approvals' execution. */
const outside = (input: Outside): TypedData =>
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

const approve = (token: string, spender: string, amount: bigint): Call => ({
  calldata: [spender, num.toHex(amount), "0x0"],
  contractAddress: token,
  entrypoint: "approve",
});

// The approvals a relayed batch that deposits 1 STRK and spends privately asks for: the
// extension's own `approveCalls`, with the relay paying the pool fee.
const DEPOSIT = { amount: num.toHex(E18), token: STRK, type: "deposit" } as const;
const SPEND = {
  amount: num.toHex(E18),
  recipient: "0x5ec0e7",
  token: STRK,
  type: "transfer",
} as const;
const approvals = (): readonly Call[] => approveCalls([DEPOSIT, SPEND], POOL, RELAY_PAYS_POOL_FEE);

const fee = {
  amount: num.toHex(POOL_FEE),
  recipient: FEE_RECIPIENT,
  token: STRK,
  type: "withdraw",
};

const honestTyped = (params: Record<string, unknown>, typed: unknown) => ({
  fee: {
    estimated_fee_in_strk: "0x1",
    gas_token_price_in_strk: "0x1",
    suggested_max_fee_in_strk: "0x2",
  },
  fee_action: fee,
  parameters: params["parameters"],
  type: "invoke_and_apply_action",
  typed_data: typed,
});

type Exchange = { readonly body: unknown; readonly reply: unknown };

const scripted =
  (
    log: Exchange[],
    result: (body: { method: string; params: Record<string, unknown> }) => unknown,
  ) =>
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (String(input) !== PAYMASTER?.url) throw new Error("unexpected paymaster url");
    const body = JSON.parse(String(init?.body)) as {
      id: unknown;
      method: string;
      params: Record<string, unknown>;
    };
    const reply = { id: body.id, jsonrpc: "2.0", result: result(body) };
    log.push({ body, reply });
    return Response.json(reply);
  };

const answer = async <T>(run: () => Promise<T>) => {
  try {
    return { ok: plain(await run()) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

const singleAccount = (parties: Parties) => {
  const signer = parties.signers[0];
  if (!signer) throw new Error("parity signer missing");
  return { address: argentAccountAddress(signer.publicKey), signer };
};

const quote = async (parties: Parties, reply: (params: Record<string, unknown>) => unknown) => {
  if (!PAYMASTER) throw new Error("mainnet paymaster missing");
  const paymaster = PAYMASTER;
  const log: Exchange[] = [];
  const verdict = await answer(() =>
    buildStrk20PaymasterPlan({
      accountAddress: singleAccount(parties).address,
      approveCalls: approvals(),
      chainId: CHAIN_ID,
      config: paymaster,
      feeBound: { amount: POOL_FEE, kind: "exact" },
      http: scripted(log, (body) => reply(body.params)),
      nowSeconds: NOW_SECONDS,
      poolAddress: POOL,
    }),
  );
  return { exchanges: plain(log), verdict };
};

/** The quote judge over `invoke_and_apply_action` replies, accepted and refused. */
const quoteCases = async (parties: Parties) => {
  const honest = outside({ calls: approvals() });
  const [first] = approvals();
  if (!first) throw new Error("no approval");
  const cases: [string, (params: Record<string, unknown>) => unknown][] = [
    ["quote-typed-v2", (p) => honestTyped(p, honest)],
    ["quote-typed-v1", (p) => honestTyped(p, outside({ calls: approvals(), version: "1" }))],
    [
      "quote-typed-wrong-chain",
      (p) => honestTyped(p, outside({ calls: approvals(), chainId: SEPOLIA })),
    ],
    [
      "quote-typed-other-spender",
      (p) => honestTyped(p, outside({ calls: [approve(STRK, "0xbad", E18)] })),
    ],
    [
      "quote-typed-extra-call",
      (p) => honestTyped(p, outside({ calls: [...approvals(), approve(STRK, POOL, 1n)] })),
    ],
    [
      "quote-typed-amount-altered",
      (p) => honestTyped(p, outside({ calls: [approve(STRK, POOL, E18 + 1n)] })),
    ],
    [
      "quote-typed-caller-not-fee-recipient",
      (p) => honestTyped(p, outside({ calls: approvals(), caller: "0x7e1a8" })),
    ],
    [
      "quote-typed-window-short",
      (p) => honestTyped(p, outside({ calls: approvals(), executeBefore: NOW_SECONDS + 29 })),
    ],
    [
      "quote-typed-window-at-margin",
      (p) => honestTyped(p, outside({ calls: approvals(), executeBefore: NOW_SECONDS + 30 })),
    ],
    [
      "quote-typed-expired",
      (p) => honestTyped(p, outside({ calls: approvals(), executeBefore: NOW_SECONDS - 1 })),
    ],
    [
      "quote-typed-fee-altered",
      (p) => ({
        ...honestTyped(p, honest),
        fee_action: { ...fee, amount: num.toHex(POOL_FEE + 1n) },
      }),
    ],
    [
      "quote-typed-missing",
      (p) => {
        const { typed_data: _, ...rest } = honestTyped(p, honest);
        return rest;
      },
    ],
    ["quote-typed-apply-action-type", (p) => ({ ...honestTyped(p, honest), type: "apply_action" })],
  ];
  const rows = [];
  for (const [name, reply] of cases) {
    rows.push({ case: name, approvals: plain(approvals()), ...(await quote(parties, reply)) });
  }
  return rows;
};

/** A single signer's signed submit of the accepted v2 plan, and its refusals. */
const singleSubmit = async (parties: Parties) => {
  if (!PAYMASTER) throw new Error("mainnet paymaster missing");
  const paymaster = PAYMASTER;
  const { address, signer } = singleAccount(parties);
  const built = await quote(parties, (p) => honestTyped(p, outside({ calls: approvals() })));
  const plan = (built.verdict as { ok: Parameters<typeof submitStrk20PaymasterPlan>[0]["plan"] })
    .ok;
  const call = {
    calldata: ["0x1", "0x0", "0x5101", "0x1", "0x1", "0x1"],
    contractAddress: POOL,
    entrypoint: "apply_actions",
  };
  const proof = { data: "cHJvb2Y=", output: ["0x55"], proof_facts: ["0x1"] };
  const run = async (nowSeconds: number, isAuthorized: boolean) => {
    const log: Exchange[] = [];
    const hashes: string[] = [];
    const verdict = await answer(() =>
      submitStrk20PaymasterPlan({
        accountAddress: address,
        call,
        config: paymaster,
        http: scripted(log, () => ({ transaction_hash: TX_HASH })),
        isAuthorized: () => isAuthorized,
        nowSeconds,
        plan,
        proof,
        signTypedData: async (value) => {
          const hash = num.toHex(typedData.getMessageHash(value as TypedData, address));
          hashes.push(hash);
          const signed = await signAs(signer, hash);
          return [signed.r, signed.s];
        },
      }),
    );
    return { exchanges: plain(log), signedHashes: hashes, verdict };
  };
  return [
    {
      account: address,
      call,
      case: "submit-typed-single",
      plan,
      proof,
      ...(await run(NOW_SECONDS, true)),
    },
    // Ten seconds must remain when the typed data is signed.
    { case: "submit-typed-window-closing", ...(await run(NOW_SECONDS + 591, true)) },
    { case: "submit-typed-locked", ...(await run(NOW_SECONDS, false)) },
  ];
};

/** `reviewMultisigStrk20TypedData` over the parity multisig's own scope. */
const reviewCases = (parties: Parties) => {
  const scope = {
    ...SCOPE,
    accountAddress: parties.record.address,
    chainId: CHAIN_ID,
    poolAddress: POOL,
  };
  const hashed = (typed: TypedData) =>
    num.toHex(typedData.getMessageHash(typed, parties.record.address));
  const honest = outside({ calls: [approve(STRK, POOL, E18)] });
  const variants: [string, TypedData, string][] = [
    ["v2", honest, hashed(honest)],
    ...(() => {
      const v1 = outside({ calls: [approve(STRK, POOL, E18)], version: "1" });
      return [["v1", v1, hashed(v1)] as [string, TypedData, string]];
    })(),
    ["hash-mismatch", honest, "0x1234"],
    ...(
      [
        ["wrong-chain", outside({ calls: [approve(STRK, POOL, E18)], chainId: SEPOLIA })],
        ["other-spender", outside({ calls: [approve(STRK, "0xbad", E18)] })],
        ["untracked-token", outside({ calls: [approve("0x7070", POOL, E18)] })],
        ["expired", outside({ calls: [approve(STRK, POOL, E18)], executeBefore: NOW_SECONDS - 1 })],
        [
          "window-short",
          outside({ calls: [approve(STRK, POOL, E18)], executeBefore: NOW_SECONDS + 29 }),
        ],
        ["two-approvals", outside({ calls: [approve(STRK, POOL, E18), approve(STRK, POOL, 2n)] })],
        [
          "amount-high-word",
          outside({ calls: [{ ...approve(STRK, POOL, 0n), calldata: [POOL, "0x0", "0x1"] }] }),
        ],
        ["no-calls", outside({ calls: [] })],
      ] as [string, TypedData][]
    ).map(([name, typed]) => [name, typed, hashed(typed)] as [string, TypedData, string]),
  ];
  return {
    case: "typed-review",
    nowSeconds: NOW_SECONDS,
    scope,
    verdicts: variants.map(([name, typed, messageHash]) => ({
      messageHash,
      name,
      review: plain(reviewMultisigStrk20TypedData(typed, messageHash, NOW_SECONDS, scope)),
      typedData: typed,
    })),
  };
};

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
const relayRound = async (parties: Parties) => {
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
const rotatedBeforeSigning = async (parties: Parties) => {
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
const importCases = async (parties: Parties) => {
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
const fragmentCases = async (parties: Parties) => {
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

/** Every fixture line, in order. */
export const renderStrk20TypedRelay = async (): Promise<string> => {
  const parties = await parityParties();
  const lines: unknown[] = [
    {
      case: "parties",
      chainId: CHAIN_ID,
      feeRecipient: FEE_RECIPIENT,
      multisig: parties.record,
      nowSeconds: NOW_SECONDS,
      pool: POOL,
      poolFee: num.toHex(POOL_FEE),
      signers: parties.signers.map(({ accountIndex, guid, publicKey }) => ({
        accountIndex,
        guid,
        publicKey,
      })),
      single: singleAccount(parties).address,
      strk: STRK,
    },
    ...(await quoteCases(parties)),
    ...(await singleSubmit(parties)),
    reviewCases(parties),
    ...(await relayRound(parties)),
    await rotatedBeforeSigning(parties),
    ...(await importCases(parties)),
    await fragmentCases(parties),
  ];
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
};
