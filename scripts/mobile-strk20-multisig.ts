/**
 * Records the extension's multisig STRK20 relay rounds for wallet-core's step 4 (private send and
 * unshield from an Argent multisig): the held CallSet with its frozen relay fee plan, the shared
 * key and CallSet packages as published, the relay request frozen after proving, its exact
 * quote and execute bodies, and the submit and refresh decisions. Every message goes through the
 * background router of `mobile-strk20-multisig-wallet.ts`; the refusals and adversarial packages
 * are `mobile-strk20-multisig-cases.ts`. Fixed keys (the published phrase) and a fixed clock, so
 * every run writes the same bytes.
 */
import { multisigStrk20Cases, relayPlanCases } from "./mobile-strk20-multisig-cases";
import {
  heldAndCosigned,
  makeTeam,
  plain,
  prepareMessage,
  resumeToRelay,
  shareKey,
  step,
} from "./mobile-strk20-multisig-steps";
import {
  COMPILED_BLOCK,
  NOW_SECONDS,
  type Parties,
  parityParties,
  VALIDITY_BLOCKS,
} from "./mobile-strk20-multisig-wallet";

/** The multisig relay transcript replayed by wallet-core. */
export const STRK20_MULTISIG_PATH = "mobile/core/tests/fixtures/extension-strk20-multisig.jsonl";

const relayFlow = async (parties: Parties, kind: "transfer" | "withdraw") => {
  const team = await makeTeam(parties);
  const key = await shareKey(team);
  const { cosign, held } = await heldAndCosigned(team, parties, kind);
  const ready = await resumeToRelay(team, kind);
  const fresh = await step(team, () =>
    team.A.send({ id: ready.id, type: "wallet.refreshArgentMultisigStrk20" }),
  );
  const sent = await step(team, () =>
    team.A.send({ id: ready.id, type: "wallet.submitArgentMultisigStrk20Relay" }),
  );
  const relayAfter = plain(await team.A.store.getRelay(ready.id));
  const again = await team.A.send({ id: ready.id, type: "wallet.submitArgentMultisigStrk20Relay" });
  const refreshed = await team.A.send({ id: ready.id, type: "wallet.refreshArgentMultisigStrk20" });
  const request = prepareMessage(team, kind);
  return [
    ...(kind === "transfer" ? [{ case: "key-wrap", ...key }] : []),
    { case: `held-${kind}`, request, ...held },
    { case: `callset-cosign-${kind}`, ...cosign },
    { case: `relay-ready-${kind}`, request, ...ready },
    { case: `refresh-fresh-${kind}`, ...fresh },
    { case: `submit-ready-${kind}`, ...sent, relayAfter },
    { case: `submit-again-refused-${kind}`, response: again },
    { case: `refresh-after-sent-refused-${kind}`, response: refreshed },
  ];
};

// Registration compiles through the account route: its held row carries no fee plan.
const registerHeld = async (parties: Parties) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  const message = {
    kind: "register",
    multisigId: team.id,
    type: "wallet.prepareArgentMultisigStrk20",
  };
  const held = await step(team, () => team.A.send(message));
  return {
    case: "held-register-without-plan",
    request: message,
    ...held,
    heldRows: plain(await team.A.store.listHeld(team.id)),
  };
};

// A ready relay whose proof left the pool's window: Send refuses, Refresh proves it again,
// which is a new compile and so a new CallSet for co-owners to sign.
const expiredRelay = async (parties: Parties) => {
  const team = await makeTeam(parties);
  await shareKey(team);
  await heldAndCosigned(team, parties, "transfer");
  const ready = await resumeToRelay(team, "transfer");
  team.chain.block = COMPILED_BLOCK + VALIDITY_BLOCKS + 1;
  const submit = await step(team, () =>
    team.A.send({ id: ready.id, type: "wallet.submitArgentMultisigStrk20Relay" }),
  );
  const refresh = await step(team, () =>
    team.A.send({ id: ready.id, type: "wallet.refreshArgentMultisigStrk20" }),
  );
  return [
    {
      block: team.chain.block,
      case: "submit-proof-expired-refused",
      relay: ready.relay,
      ...submit,
    },
    {
      block: team.chain.block,
      case: "refresh-expired-reproves",
      ...refresh,
      heldAfter: plain(await team.A.store.listHeld(team.id)),
      relayAfter: plain(await team.A.store.getRelay(ready.id)),
    },
  ];
};

/** Every fixture line, in order. */
export const renderStrk20Multisig = async (): Promise<string> => {
  const parties = await parityParties();
  const lines: unknown[] = [
    {
      case: "parties",
      multisig: parties.record,
      scalarDerivation: "deriveStrk20ViewingKey(deriveStarknetKeypair(parity phrase, 0, 9))",
      signers: parties.signers.map(({ accountIndex, guid, publicKey }) => ({
        accountIndex,
        guid,
        publicKey,
      })),
      nowSeconds: NOW_SECONDS,
    },
    ...(await relayFlow(parties, "transfer")),
    ...(await relayFlow(parties, "withdraw")),
    await registerHeld(parties),
    ...(await expiredRelay(parties)),
    ...(await relayPlanCases(parties)),
    ...(await multisigStrk20Cases(parties)),
  ];
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
};
