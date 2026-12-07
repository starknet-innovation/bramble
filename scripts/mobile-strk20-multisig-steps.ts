/**
 * The steps `mobile-strk20-multisig.ts` and its cases share: the prepare message, an exchange-
 * logged step, sharing the key, holding and co-signing a CallSet, and resuming it into a relay.
 */

import { createNostrCoordinationStore } from "@bramble/multisig/coordination";
import { relayClaimSlots } from "@bramble/privacy/relay-claim-slots";
import { createMemoryStore } from "@bramble/store/kv";
import { num } from "starknet";
import { isRelayPlanLive } from "../apps/extension/src/background/multisig/multisig-strk20-held";
import { coordinationNetwork } from "../tests/support/nostr-coordination-network";
import type { MultisigSigner } from "./mobile-multisig-transactions";
import {
  type Chain,
  COMPILED_BLOCK,
  type Exchange,
  makeWallet,
  NOW_SECONDS,
  type Parties,
  STRK,
  type Wallet,
} from "./mobile-strk20-multisig-wallet";

/** JSON round trip: what a store or answer holds, as it would be written. */
export const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

/** A recipient that is neither a member nor the multisig. */
export const RECIPIENT = "0x5ec0e7";

/** The prepare message for a 1 STRK private send or unshield. */
export const prepareMessage = (team: Team, kind: "transfer" | "withdraw") => ({
  amount: "1",
  kind,
  multisigId: team.id,
  recipient: RECIPIENT,
  tokenId: `SN_MAIN:STRK:${num.toHex64(STRK)}`,
  type: "wallet.prepareArgentMultisigStrk20",
});

/** Runs `step` with an empty exchange log and returns its answer and the bodies sent. */
export const step = async (team: Team, run: () => Promise<unknown>) => {
  team.log.splice(0);
  const response = await run();
  return { exchanges: plain(team.log), response };
};

/** Shares the key from A to B, returning both answers and the package. */
export const shareKey = async (team: Team) => {
  const shared = await team.A.send({
    multisigId: team.id,
    type: "wallet.shareArgentMultisigStrk20Key",
  });
  return { package: team.wraps.at(-1), shared, synced: await team.sync(team.B) };
};

/** A's prepare until it holds, then B's co-signature over the shared CallSet. */
export const heldAndCosigned = async (
  team: Team,
  parties: Parties,
  kind: "transfer" | "withdraw",
) => {
  const held = await step(team, () => team.A.send(prepareMessage(team, kind)));
  const id = (held.response as { id: string }).id;
  const rows = plain(await team.A.store.listHeld(team.id)) as { plan?: unknown }[];
  const proposed = await team.A.send({ id, type: "wallet.shareArgentMultisigStrk20Authorization" });
  const proposal = team.wraps.at(-1);
  const imported = await team.sync(team.B);
  const received = plain(await team.B.store.getAuthorization(id, parties.scalar));
  const signed = await team.B.send({ id, type: "wallet.signArgentMultisigStrk20Authorization" });
  const returned = await team.B.send({ id, type: "wallet.shareArgentMultisigStrk20Authorization" });
  const cosigned = team.wraps.at(-1);
  const merged = await team.sync(team.A);
  return {
    cosign: { cosigned, imported, merged, received, returned, signed },
    held: {
      ...held,
      authorization: plain(await team.A.store.getAuthorization(id, parties.scalar)),
      heldRows: rows,
      planLive: rows.map((row) => isRelayPlanLive(row.plan, NOW_SECONDS)),
      proposal,
      proposed,
    },
    id,
  };
};

/** A's prepare again once the CallSet is ready: the frozen relay request. */
export const resumeToRelay = async (team: Team, kind: "transfer" | "withdraw") => {
  const resumed = await step(team, () => team.A.send(prepareMessage(team, kind)));
  const id = (resumed.response as { id: string }).id;
  const relay = plain(await team.A.store.getRelay(id)) as { call: { calldata: string[] } } | null;
  return {
    ...resumed,
    heldAfter: plain(await team.A.store.listHeld(team.id)),
    id,
    relay,
    relayClaimSlots: relay ? relayClaimSlots(relay.call.calldata) : null,
  };
};

/** One wrap as a wallet published it: its application data, before Krusty seals it. */
export type Published = {
  readonly content: unknown;
  readonly from: string;
  readonly identifier: string;
};

/**
 * Two co-owners (signers 0 and 1 of the parity multisig) on one relay, each with the other saved
 * as a Nostr contact, A holding the shared key. `wraps` collects every package either publishes.
 */
export const makeTeam = async (parties: Parties) => {
  const [first, second] = parties.signers;
  if (!first || !second) throw new Error("parity signers missing");
  const chain: Chain = {
    block: COMPILED_BLOCK + 10,
    signerPublicKeys: parties.current.signerPublicKeys,
    threshold: parties.current.threshold,
  };
  const network = coordinationNetwork();
  const log: Exchange[] = [];
  const wraps: Published[] = [];
  const nostr = { A: "11".repeat(32), B: "22".repeat(32) } as const;
  const wallet = async (name: "A" | "B", signer: MultisigSigner) => {
    const identity = network.identity(nostr[name]);
    return makeWallet({
      chain,
      checkpoints: createNostrCoordinationStore({ store: createMemoryStore() }),
      coordination: {
        ...identity,
        wrap: async (request) => {
          wraps.push({
            content: JSON.parse(request.content),
            from: name,
            identifier: request.identifier,
          });
          return identity.wrap(request);
        },
      },
      log,
      parties,
      signer,
    });
  };
  const A = await wallet("A", first);
  const B = await wallet("B", second);
  for (const [own, other, key] of [
    [A, B, nostr.B],
    [B, A, nostr.A],
  ] as const) {
    await own.preferencesStore.saveAddress({
      address: other.account.address,
      label: "Co-owner",
      networkId: "SN_MAIN",
      nostrPublicKey: key,
      publicKeyX: other.account.publicKeyX,
    });
  }
  const id = parties.record.id;
  await A.send({ multisigId: id, type: "wallet.createArgentMultisigStrk20Key" });
  /** Delivers `content` to B as a package from A's contact, without A publishing it. */
  const deliver = async (content: unknown, identifier: string) =>
    network.pushEvent(
      JSON.parse(
        await network.identity(nostr.A).wrap({
          content: JSON.stringify(content),
          identifier,
          recipientPublicKey: nostr.B,
        }),
      ),
    );
  const sync = (wallet: Wallet) =>
    wallet.send({ multisigId: id, type: "wallet.syncArgentMultisigIntents" });
  return { A, B, chain, deliver, id, log, sync, wraps };
};
export type Team = Awaited<ReturnType<typeof makeTeam>>;
