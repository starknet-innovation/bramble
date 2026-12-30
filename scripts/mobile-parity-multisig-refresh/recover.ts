/**
 * The `recover` block (wallet-core audit A20): the background's own `wallet.refreshMultisig`
 * handler (`refreshMultisig`, reached through the exported `handleMultisigOps`) over a registry
 * seeded with the case's intents. Each refresh runs `resolveConsumedNonceIntents` first, which
 * reads the nonce only when an open intent or a short stale one is present, then
 * `recoverStaleIntentsFor`, so every stale intent with all its signatures has its signed hash
 * looked up (`recoverStaleArgentIntent`), before `markObservedArgentIntentOutcomes` and
 * `markChangedIntentsStale`.
 *
 * The status read and the nonce read are the production ones (`createDefaultRuntimeRpc`'s
 * `getTransactionStatuses` and `multisig.getNonce`) over starknet.js, their JSON-RPC answered by
 * a canned node through the global `fetch`; their endpoint list is the one placeholder URL, so a
 * transport failure is one attempt. The authority read (`multisig.getConfig`) is a stub
 * answering the record's own configuration, so no intent goes stale over its config.
 *
 * Per refresh, `requests` lists every JSON-RPC request in order with the reply fed (`transport`
 * when the fetch failed); `intentsAfter` is the registry's intents of the account and
 * `activityAfter` the activity log, both after the refresh.
 */
import {
  type ArgentMultisigSigningIntent,
  staleArgentMultisigIntent,
} from "@bramble/multisig/repository";
import { resetRpcEndpointCooldownsForTests } from "@bramble/starknet/provider";
import { handleMultisigOps } from "../../apps/extension/src/background/multisig/multisig-ops";
import { createDefaultRuntimeRpc } from "../../apps/extension/src/background/runtime/runtime-rpc";
import { CONTACT, RECIPIENT } from "../mobile-parity-calls/shared";
import { transferTo } from "../mobile-parity-multisig-import/review";
import {
  caseWallet,
  currentAuthority,
  intentFor,
  NONCE,
  type Setup,
  withSignatures,
} from "../mobile-parity-multisig-import/shared";
import { PLACEHOLDER_URLS } from "../mobile-transactions-capture";
import { type Answer, cannedFetch, type Exchange } from "./node";

const ACCEPTED: Answer = {
  result: { execution_status: "SUCCEEDED", finality_status: "ACCEPTED_ON_L2" },
};
const RECEIVED: Answer = { result: { finality_status: "RECEIVED" } };
const REVERTED: Answer = {
  result: { execution_status: "REVERTED", finality_status: "ACCEPTED_ON_L2" },
};
const REJECTED: Answer = { result: { finality_status: "REJECTED" } };
const NODE_ERROR: Answer = { error: { code: -32603, message: "Internal error" } };
const MOVED = "0x6";

type Intents = Awaited<ReturnType<typeof intentsFor>>;

/** The intents cases seed: two fully signed stale transfers, a short one, a ready one. */
const intentsFor = async (setup: Setup) => {
  const toContact = await intentFor(setup, [transferTo(CONTACT)], []);
  const toRecipient = await intentFor(setup, [transferTo(RECIPIENT)], []);
  const stale = async (intent: ArgentMultisigSigningIntent, signers: readonly number[]) =>
    staleArgentMultisigIntent(await withSignatures(setup, intent, signers), "nonce");
  return {
    ready: await withSignatures(setup, toRecipient, [1, 2]),
    shortOpen: await withSignatures(setup, toContact, [1]),
    shortStale: await stale(toContact, [1]),
    stale: await stale(toContact, [1, 2]),
    staleOther: await stale(toRecipient, [1, 2]),
  };
};

type Case = {
  readonly name: string;
  readonly seeded: (i: Intents) => readonly ArgentMultisigSigningIntent[];
  /** The status reply by which seeded intent's hash; unlisted hashes are not found. */
  readonly statuses: (i: Intents) => Readonly<Record<string, Answer>>;
  readonly nonce?: string;
  readonly refreshes?: number;
};

const hashOf = (intent: ArgentMultisigSigningIntent): string => intent.prepared.transactionHash;

const CASES: readonly Case[] = [
  {
    name: "a stale signed intent found accepted is submitted and journaled",
    seeded: (i) => [i.stale],
    statuses: (i) => ({ [hashOf(i.stale)]: ACCEPTED }),
  },
  {
    name: "a stale signed intent the node has received is submitted",
    seeded: (i) => [i.stale],
    statuses: (i) => ({ [hashOf(i.stale)]: RECEIVED }),
  },
  {
    name: "a reverted one is journaled, stays stale, and is not looked up again",
    refreshes: 2,
    seeded: (i) => [i.stale],
    statuses: (i) => ({ [hashOf(i.stale)]: REVERTED }),
  },
  {
    name: "a rejected one with the nonce unchanged",
    seeded: (i) => [i.stale],
    statuses: (i) => ({ [hashOf(i.stale)]: REJECTED }),
  },
  {
    name: "a rejected one with the nonce moved",
    nonce: MOVED,
    seeded: (i) => [i.stale],
    statuses: (i) => ({ [hashOf(i.stale)]: REJECTED }),
  },
  {
    name: "a stale signed intent not found stays stale",
    seeded: (i) => [i.stale],
    statuses: () => ({}),
  },
  {
    // A JSON-RPC error other than not-found reads as found but unseen: `unknown`, no transport
    // failure, so the endpoint does not cool down.
    name: "a node error for one hash leaves it stale and the refresh goes on to the next",
    seeded: (i) => [i.stale, i.staleOther],
    statuses: (i) => ({ [hashOf(i.stale)]: ACCEPTED, [hashOf(i.staleOther)]: NODE_ERROR }),
  },
  {
    // The failed endpoint cools down, so the second lookup fails without a request.
    name: "an unreachable node leaves both stale",
    seeded: (i) => [i.stale, i.staleOther],
    statuses: (i) => ({ [hashOf(i.stale)]: ACCEPTED, [hashOf(i.staleOther)]: "transport" }),
  },
  {
    name: "a short stale intent and a ready one at the current nonce are not status-looked-up",
    seeded: (i) => [i.shortStale, i.ready],
    statuses: (i) => ({ [hashOf(i.shortStale)]: ACCEPTED, [hashOf(i.ready)]: ACCEPTED }),
  },
  {
    name: "a short open intent whose nonce moved and whose hash was accepted is submitted",
    nonce: MOVED,
    seeded: (i) => [i.shortOpen],
    statuses: (i) => ({ [hashOf(i.shortOpen)]: ACCEPTED }),
  },
  {
    name: "a short open intent whose nonce moved is not staled by one not-found",
    nonce: MOVED,
    seeded: (i) => [i.shortOpen],
    statuses: () => ({}),
  },
  {
    name: "two stale signed intents in one refresh",
    seeded: (i) => [i.stale, i.staleOther],
    statuses: (i) => ({ [hashOf(i.stale)]: ACCEPTED, [hashOf(i.staleOther)]: REVERTED }),
  },
];

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

const runCase = async (setup: Setup, intents: Intents, item: Case) => {
  resetRpcEndpointCooldownsForTests();
  const nonce = item.nonce ?? NONCE;
  const authority = currentAuthority(setup.record);
  const { deps, store } = await caseWallet(setup, { authority, nonce });
  const seeded = item.seeded(intents);
  for (const intent of seeded) {
    if ((await store.upsertIntent(intent)) !== "stored") {
      throw new Error(`${item.name}: the registry refused a seeded intent`);
    }
  }
  const real = createDefaultRuntimeRpc({ readPreferences: () => deps.preferencesStore.read() });
  const realNonce = real.multisig?.getNonce;
  if (!realNonce) throw new Error("the production runtime has no multisig nonce read");
  const onePlaceholder = <T extends { readonly rpcUrls: readonly string[] }>(input: T): T => ({
    ...input,
    rpcUrls: PLACEHOLDER_URLS,
  });
  const routed = {
    ...deps,
    runtimeRpc: {
      ...deps.runtimeRpc,
      getTransactionStatuses: (input: Parameters<typeof real.getTransactionStatuses>[0]) =>
        real.getTransactionStatuses(onePlaceholder(input)),
      multisig: {
        ...deps.runtimeRpc.multisig,
        getNonce: (input: Parameters<typeof realNonce>[0]) => realNonce(onePlaceholder(input)),
      },
    },
  } as typeof deps;
  const statuses = item.statuses(intents);
  const refreshes = [];
  for (let n = 0; n < (item.refreshes ?? 1); n += 1) {
    const requests: Exchange[] = [];
    const response = await cannedFetch(requests, { nonce, statuses }, () =>
      handleMultisigOps(routed, "wallet.refreshMultisig", {
        multisigId: setup.record.id,
        type: "wallet.refreshMultisig",
      }),
    );
    refreshes.push({
      activityAfter: plain(await deps.activity.list()),
      intentsAfter: plain(
        (await store.listIntents()).filter((intent) => intent.accountId === setup.record.id),
      ),
      ok: (response as { readonly ok?: unknown } | null)?.ok === true,
      requests,
    });
  }
  return { authority, name: item.name, nonce, refreshes, seeded: plain(seeded) };
};

/** Every recover case, in order. */
export const computeRecoveries = async (setup: Setup): Promise<readonly object[]> => {
  const intents = await intentsFor(setup);
  const out = [];
  for (const item of CASES) out.push(await runCase(setup, intents, item));
  return out;
};
