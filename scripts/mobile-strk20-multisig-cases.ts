/**
 * The multisig STRK20 refusals the extension's own validators decide, for
 * `mobile-strk20-multisig.ts`: lapsed, altered and stale held plans, relay quotes outside the
 * reviewed route (a typed-data reply among them), co-owner packages altered or bound to another
 * scope, signer set or threshold, repeated or reordered fragments, and the typed-data relay
 * invite wallet-core does not take yet. Each line records the input and the extension's answer.
 */
import {
  isMultisigStrk20Authorization,
  MULTISIG_STRK20_AUTHORIZATION_IDENTIFIER,
  type MultisigStrk20Authorization,
  type MultisigStrk20RelayRequest,
  multisigStrk20CallSetHash,
  withMultisigStrk20RelayFragment,
} from "@bramble/privacy/multisig-strk20";
import { argentSignerGuid } from "@bramble/starknet/account-contracts";
import { STARKNET_NETWORKS } from "@bramble/wallet-model/networks";
import { num, OutsideExecutionVersion, outsideExecution, typedData } from "starknet";
import { isRelayPlanLive } from "../apps/extension/src/background/multisig/multisig-strk20-held";
import { signAs } from "./mobile-multisig-transactions";
import {
  heldAndCosigned,
  makeTeam,
  plain,
  prepareMessage,
  shareKey,
  step,
  type Team,
} from "./mobile-strk20-multisig-steps";
import {
  CHAIN_ID,
  honestQuote,
  NOW_SECONDS,
  type Parties,
  POOL,
  POOL_FEE,
  STRK,
} from "./mobile-strk20-multisig-wallet";

type Row = { id: string; plan?: Record<string, unknown> } & Record<string, unknown>;

// A team whose CallSet for a transfer is signed by both co-owners, with A's held row.
const cosignedTeam = async (parties: Parties) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  await heldAndCosigned(team, parties, "transfer");
  const [row] = (await team.A.store.listHeld(team.id)) as unknown as Row[];
  if (!row?.plan) throw new Error("no held relay plan");
  return { row, team };
};

// A prepares the same transfer again after `change`; the held row and relay before and after.
const resumeAfter = async (
  parties: Parties,
  name: string,
  change: (team: Team, row: Row) => Promise<unknown>,
) => {
  const { row, team } = await cosignedTeam(parties);
  const changed = await change(team, row);
  const heldBefore = plain(await team.A.store.listHeld(team.id));
  const resumed = await step(team, () => team.A.send(prepareMessage(team, "transfer")));
  const id = (resumed.response as { id?: string }).id ?? "";
  return {
    case: name,
    changed: plain(changed),
    heldBefore,
    ...resumed,
    heldAfter: plain(await team.A.store.listHeld(team.id)),
    relay: plain(await team.A.store.getRelay(id)),
  };
};

const withPlan = async (team: Team, row: Row, plan: Record<string, unknown>) => {
  const next = { ...row, plan };
  return { plan, stored: await team.A.store.putHeld(next as never) };
};

// Signer 2 replaced by signer 3, in GUID order as records keep them.
const rotatedSigners = (parties: Parties): string[] =>
  parties.current.signerPublicKeys
    .map((key) =>
      key === parties.signers[2]?.publicKey ? (parties.signers[3]?.publicKey ?? "") : key,
    )
    .sort((x, y) => (BigInt(argentSignerGuid(x)) < BigInt(argentSignerGuid(y)) ? -1 : 1));

type SignerChange = Partial<Pick<Team["chain"], "signerPublicKeys" | "threshold">>;

// The chain's signer set or threshold changes. `observed`, both wallets' records advance to it
// through the store's `updateCurrentConfig`, as `reconcileArgentCurrentConfig` does once it has
// matched the accepted signer-change intent.
const changeSigners = async (
  team: Team,
  parties: Parties,
  change: SignerChange,
  observed: boolean,
) => {
  Object.assign(team.chain, change);
  const current = parties.current;
  const next = { signerPublicKeys: team.chain.signerPublicKeys, threshold: team.chain.threshold };
  const updated = [];
  if (observed) {
    for (const wallet of [team.A, team.B]) {
      updated.push(await wallet.multisigStore.updateCurrentConfig(team.id, current, next));
    }
  }
  return { ...change, recordsUpdated: updated };
};

const authorizationUntil = (executeBefore: string) => ({
  caller: "0x7e1a7",
  executeAfter: "0x1",
  executeBefore,
  publicCallCount: 1,
});

/** `isRelayPlanLive` verdicts, and the held-plan cases resumed through the router. */
export const relayPlanCases = async (parties: Parties): Promise<readonly unknown[]> => {
  const { row } = await cosignedTeam(parties);
  const plan = row.plan ?? {};
  const plans = [
    ["no-authorization", plan],
    [
      "authorization-live",
      { ...plan, authorization: authorizationUntil(num.toHex(NOW_SECONDS + 121)) },
    ],
    [
      "authorization-at-margin",
      { ...plan, authorization: authorizationUntil(num.toHex(NOW_SECONDS + 120)) },
    ],
    [
      "authorization-expired",
      { ...plan, authorization: authorizationUntil(num.toHex(NOW_SECONDS - 1)) },
    ],
    ["authorization-without-deadline", { ...plan, authorization: { caller: "0x7e1a7" } }],
    ["authorization-malformed-deadline", { ...plan, authorization: authorizationUntil("soon") }],
  ] as const;
  const lapsed = { ...plan, authorization: authorizationUntil(num.toHex(NOW_SECONDS + 60)) };
  const fee = plan["feeAction"] as Record<string, unknown>;
  const rotated = rotatedSigners(parties);
  return [
    {
      case: "relay-plan-live",
      marginSeconds: 120,
      nowSeconds: NOW_SECONDS,
      verdicts: plans.map(([name, value]) => ({
        live: isRelayPlanLive(value, NOW_SECONDS),
        name,
        plan: value,
      })),
    },
    await resumeAfter(parties, "held-plan-lapsed-dropped", (team, held) =>
      withPlan(team, held, lapsed),
    ),
    await resumeAfter(parties, "held-plan-fee-altered", (team, held) =>
      withPlan(team, held, { ...plan, feeAction: { ...fee, amount: num.toHex(POOL_FEE * 2n) } }),
    ),
    await resumeAfter(parties, "held-signer-rotation-unobserved", async (team) =>
      changeSigners(team, parties, { signerPublicKeys: rotated }, false),
    ),
    await resumeAfter(parties, "held-signer-rotation-dropped", async (team) =>
      changeSigners(team, parties, { signerPublicKeys: rotated }, true),
    ),
    await resumeAfter(parties, "held-threshold-change-dropped", async (team) =>
      changeSigners(team, parties, { threshold: 3 }, true),
    ),
  ];
};

// The relay's answer to a quote, replaced; A's prepare answers with the extension's refusal.
const quoteCase = async (
  parties: Parties,
  name: string,
  quote: (params: Record<string, unknown>) => unknown,
) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  team.chain.quote = quote;
  return { case: name, ...(await step(team, () => team.A.send(prepareMessage(team, "transfer")))) };
};

const quoteCases = async (parties: Parties) => [
  await quoteCase(parties, "quote-fee-altered", (params) => {
    const honest = honestQuote(params);
    return { ...honest, fee_action: { ...honest.fee_action, amount: num.toHex(POOL_FEE + 1n) } };
  }),
  await quoteCase(parties, "quote-fee-to-multisig", (params) => {
    const honest = honestQuote(params);
    return { ...honest, fee_action: { ...honest.fee_action, recipient: parties.record.address } };
  }),
  await quoteCase(parties, "quote-typed-data-route", (params) => ({
    ...honestQuote(params),
    type: "invoke_and_apply_action",
    typed_data: typedRelay(parties).typedData,
  })),
  await quoteCase(parties, "quote-apply-action-with-typed-data", (params) => ({
    ...honestQuote(params),
    typed_data: typedRelay(parties).typedData,
  })),
];

// A typed-data relay as `freezeRelay` writes one for an `invoke_and_apply_action` plan: the
// paymaster's outside execution (one pool approval), collecting the multisig's fragments.
const typedRelay = (parties: Parties) => {
  const executeBefore = num.toHex(NOW_SECONDS + 600);
  const typed = outsideExecution.getTypedData(
    CHAIN_ID,
    { caller: "0x7e1a7", execute_after: "0x1", execute_before: executeBefore },
    "0x5",
    [
      {
        calldata: [POOL, num.toHex(10n ** 18n), "0x0"],
        contractAddress: STRK,
        entrypoint: "approve",
      },
    ],
    OutsideExecutionVersion.V2,
  );
  const messageHash = num.toHex(typedData.getMessageHash(typed, parties.record.address));
  const facts = ["0x1", "0x2", "0x3", "0x4", "0x6acfc0", "0x6", "0x7", "0x1", "0xabc"];
  const relay: MultisigStrk20RelayRequest = {
    accountAddress: parties.record.address,
    accountId: parties.record.id,
    authorization: authorizationUntil(executeBefore),
    call: {
      calldata: ["0x1", "0x0", "0x5101", "0x1", "0x1", "0x1"],
      contractAddress: POOL,
      entrypoint: "apply_actions",
    },
    feeAction: { amount: num.toHex(POOL_FEE), recipient: "0x7e1a7", token: STRK, type: "withdraw" },
    fragments: [],
    id: `${parties.record.id}:${messageHash}`,
    messageHash,
    proof: { data: "cHJvb2Y=", output: ["0x55"], proof_facts: facts },
    request: {
      amount: num.toHex(10n ** 18n),
      kind: "transfer",
      recipient: "0x5ec0e7",
      token: STRK,
    },
    signerPublicKeys: parties.current.signerPublicKeys,
    state: "collecting",
    summary: "Transfer from this multisig's private balance",
    threshold: parties.current.threshold,
    typedData: typed,
  };
  return relay;
};

// The typed-data route: a collecting relay A cannot send, its `kind: "relay"` invite as
// published, B's import of it, and the relay fragment merge's refusals.
const typedRelayCases = async (parties: Parties) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  const relay = typedRelay(parties);
  const [a, b, outsider] = [parties.signers[0], parties.signers[1], parties.signers[4]];
  if (!a || !b || !outsider || !relay.messageHash) throw new Error("parity signers missing");
  const own = { ...(await signAs(a, relay.messageHash)), publicKey: a.publicKey };
  const collecting = withMultisigStrk20RelayFragment(relay, own);
  if (!collecting) throw new Error("own relay fragment refused");
  const upserted = await team.A.store.upsertRelay(collecting);
  const submit = await team.A.send({
    id: relay.id,
    type: "wallet.submitArgentMultisigStrk20Relay",
  });
  const shared = await team.A.send({
    id: relay.id,
    type: "wallet.shareArgentMultisigStrk20Authorization",
  });
  const invite = team.wraps.at(-1);
  const imported = await team.sync(team.B);
  const theirs = { ...(await signAs(b, relay.messageHash)), publicKey: b.publicKey };
  const stranger = {
    ...(await signAs(outsider, relay.messageHash)),
    publicKey: outsider.publicKey,
  };
  const ready = withMultisigStrk20RelayFragment(collecting, theirs);
  const reversed = ready ? { ...ready, fragments: [...ready.fragments].reverse() } : null;
  return [
    { case: "submit-collecting-refused", relay: plain(collecting), response: submit, upserted },
    {
      case: "relay-invite-wrap",
      imported,
      invite,
      receivedInvite: plain(await team.B.store.getInvite(relay.id)),
      shared,
    },
    {
      case: "relay-fragments",
      fragments: { cosigner: theirs, own, stranger },
      merged: plain(ready),
      repeated: plain(withMultisigStrk20RelayFragment(collecting, own)),
      reversedStored: reversed ? await team.A.store.upsertRelay(reversed) : null,
      strangerMerged: plain(withMultisigStrk20RelayFragment(collecting, stranger)),
    },
  ];
};

type Package = { authorization: MultisigStrk20Authorization; kind: string; version: number };

// The proposer's CallSet package, as A publishes it for a transfer.
const proposal = async (parties: Parties) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  const { held } = await heldAndCosigned(team, parties, "transfer");
  return (held.proposal as { content: Package }).content;
};

// Rehashes calls and re-signs as A, so only the property under test is wrong.
const resigned = async (parties: Parties, base: MultisigStrk20Authorization) => {
  const hash =
    multisigStrk20CallSetHash(base.accountAddress, base.calls, base.chainId, parties.scalar) ??
    "0x0";
  const a = parties.signers[0];
  if (!a) throw new Error("parity signer missing");
  const signed = { ...(await signAs(a, hash)), publicKey: a.publicKey };
  return { ...base, fragments: [signed], hash, id: `${base.accountId}:${hash}` };
};

// B, holding the key, receives `content` from A's contact and syncs.
const importCase = async (
  parties: Parties,
  name: string,
  content: Package,
  chain: SignerChange = {},
) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  if (Object.keys(chain).length > 0) await changeSigners(team, parties, chain, true);
  await team.deliver(content, MULTISIG_STRK20_AUTHORIZATION_IDENTIFIER);
  const synced = await team.sync(team.B);
  return {
    case: name,
    ...(Object.keys(chain).length > 0 ? { chain } : {}),
    package: content,
    stored: plain(await team.B.store.getAuthorization(content.authorization.id, parties.scalar)),
    synced,
    valid: isMultisigStrk20Authorization(content.authorization, parties.scalar),
  };
};

const importCases = async (parties: Parties) => {
  const pkg = await proposal(parties);
  const base = pkg.authorization;
  const call = base.calls[0];
  if (!call) throw new Error("no proposed call");
  const at = call.calldata.length - 2;
  const altered = {
    ...call,
    calldata: call.calldata.map((felt, index) =>
      index === at ? num.toHex(BigInt(felt) + 1n) : felt,
    ),
  };
  const [a, b, , newMember, outsider] = parties.signers;
  if (!a || !b || !newMember || !outsider) throw new Error("parity signers missing");
  const fragmentOf = async (signer: typeof a) => ({
    ...(await signAs(signer, base.hash)),
    publicKey: signer.publicKey,
  });
  const byGuid = [await fragmentOf(a), await fragmentOf(b)].sort((x, y) =>
    BigInt(argentSignerGuid(x.publicKey)) < BigInt(argentSignerGuid(y.publicKey)) ? -1 : 1,
  );
  const as = (authorization: MultisigStrk20Authorization): Package => ({ ...pkg, authorization });
  const rotated = rotatedSigners(parties);
  const sepolia = STARKNET_NETWORKS.SN_SEPOLIA.chainId;
  return [
    await importCase(parties, "import-callset-honest", pkg),
    await importCase(parties, "import-callset-altered-call", as({ ...base, calls: [altered] })),
    await importCase(
      parties,
      "import-callset-altered-call-rehashed",
      as({
        ...(await resigned(parties, { ...base, calls: [altered] })),
        fragments: base.fragments,
      }),
    ),
    await importCase(
      parties,
      "import-callset-wrong-chain",
      as(await resigned(parties, { ...base, chainId: sepolia })),
    ),
    await importCase(
      parties,
      "import-callset-wrong-pool",
      as(await resigned(parties, { ...base, calls: [{ ...call, contractAddress: "0x7001" }] })),
    ),
    await importCase(
      parties,
      "import-callset-wrong-multisig",
      as({ ...base, accountId: `SN_MAIN:${num.toHex(BigInt(base.accountAddress) + 1n)}` }),
    ),
    await importCase(parties, "import-callset-signer-rotation", pkg, { signerPublicKeys: rotated }),
    await importCase(parties, "import-callset-threshold-change", pkg, { threshold: 3 }),
    await importCase(
      parties,
      "import-callset-duplicate-fragments",
      as({ ...base, fragments: [...base.fragments, ...base.fragments] }),
    ),
    await importCase(
      parties,
      "import-callset-ready-in-guid-order",
      as({ ...base, fragments: byGuid, state: "ready" }),
    ),
    await importCase(
      parties,
      "import-callset-ready-reordered",
      as({ ...base, fragments: [...byGuid].reverse(), state: "ready" }),
    ),
    await importCase(
      parties,
      "import-callset-stranger-fragment",
      as({ ...base, fragments: [await fragmentOf(outsider)] }),
    ),
  ];
};

/** The quote, typed-relay and import cases. */
export const multisigStrk20Cases = async (parties: Parties): Promise<readonly unknown[]> => [
  ...(await quoteCases(parties)),
  ...(await typedRelayCases(parties)),
  ...(await importCases(parties)),
];
