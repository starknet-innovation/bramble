/**
 * The `sources` and `verdict` blocks: `readOwner` (`account-owner-proof.ts`) with a stubbed
 * `getAccountOwner` answering per source. `sources` records which endpoints each source was
 * asked (the configured list without the Foundation-direct node, then that node alone), with and
 * without a custom endpoint; `verdict` records, for a pair of readings, the refusal or the owner
 * found and the class its record keeps (`recordClassHash`).
 */
import { createPreferencesStore } from "@bramble/settings/preferences";
import type { AccountOwnerReading } from "@bramble/starknet/rpc";
import { createMemoryStore } from "@bramble/store/kv";
import {
  ARGENT_ACCOUNT_CLASS_HASH,
  BRAAVOS_DEPLOYMENT_CLASS_HASH,
} from "@bramble/wallet-model/account-families";
import {
  readOwner,
  recordClassHash,
} from "../../apps/extension/src/background/onboarding/account-owner-proof";
import { defaultRuntimeRpc } from "../../apps/extension/src/background/runtime/runtime-rpc";
import { ARGENT_031, BRAAVOS_CURRENT, BRAAVOS_LEGACY, OWNER_KEY, PASTED } from "./shared";

type Reading = AccountOwnerReading | "fails";
type Network = "SN_MAIN" | "SN_SEPOLIA";

const owner = (family: "argent" | "braavos", classHash: string, key = OWNER_KEY): Reading => ({
  classHash,
  family,
  kind: "owner",
  ownerPublicKey: key,
});

const proveWith = async (
  answer: (rpcUrls: readonly string[], witness: boolean) => Reading,
  networkId: Network,
  rpcOverride?: string,
) => {
  const preferencesStore = createPreferencesStore({ store: createMemoryStore() });
  if (rpcOverride) await preferencesStore.setRpcOverride({ networkId, rpcUrl: rpcOverride });
  const asked: (readonly string[])[] = [];
  let reads = 0;
  const runtimeRpc = {
    ...defaultRuntimeRpc,
    async getAccountOwner(input: { readonly rpcUrls: readonly string[] }) {
      asked.push(input.rpcUrls);
      const reading = answer(input.rpcUrls, reads++ === 1);
      if (reading === "fails") throw new Error("unreachable");
      return reading;
    },
  };
  const outcome = await readOwner({ preferencesStore, runtimeRpc }, PASTED, networkId);
  return { asked, outcome };
};

/** Which endpoints each source reads, per network, with and without a custom endpoint. */
export const computeSources = async (): Promise<readonly object[]> => {
  const rows: object[] = [];
  for (const networkId of ["SN_MAIN", "SN_SEPOLIA"] as const) {
    for (const rpcOverride of [undefined, "https://rpc.custom.example/v0_10"]) {
      const { asked } = await proveWith(() => owner("argent", ARGENT_031), networkId, rpcOverride);
      rows.push({
        networkId,
        primary: asked[0],
        rpcOverride: rpcOverride ?? null,
        witness: asked[1],
      });
    }
  }
  return rows;
};

const VERDICTS: readonly (readonly [string, Reading, Reading])[] = [
  [
    "argent owner agreed",
    owner("argent", ARGENT_ACCOUNT_CLASS_HASH),
    owner("argent", ARGENT_ACCOUNT_CLASS_HASH),
  ],
  ["argent 0.3.1 owner agreed", owner("argent", ARGENT_031), owner("argent", ARGENT_031)],
  [
    "class spelled two ways",
    owner("argent", ARGENT_031),
    owner("argent", `0x${ARGENT_031.slice(2).padStart(64, "0").toUpperCase()}`),
  ],
  ["braavos current agreed", owner("braavos", BRAAVOS_CURRENT), owner("braavos", BRAAVOS_CURRENT)],
  ["braavos legacy agreed", owner("braavos", BRAAVOS_LEGACY), owner("braavos", BRAAVOS_LEGACY)],
  [
    "braavos 1.0.0 agreed",
    owner("braavos", BRAAVOS_DEPLOYMENT_CLASS_HASH),
    owner("braavos", BRAAVOS_DEPLOYMENT_CLASS_HASH),
  ],
  ["owners differ", owner("argent", ARGENT_031), owner("argent", ARGENT_031, "0x5")],
  ["classes differ", owner("argent", ARGENT_031), owner("argent", ARGENT_ACCOUNT_CLASS_HASH)],
  ["families differ", owner("argent", ARGENT_031), owner("braavos", ARGENT_031)],
  ["one not deployed", owner("argent", ARGENT_031), { kind: "not-deployed" }],
  ["both not deployed", { kind: "not-deployed" }, { kind: "not-deployed" }],
  ["both bramble's own", { kind: "bramble-account" }, { kind: "bramble-account" }],
  ["both unsupported", { kind: "unsupported-class" }, { kind: "unsupported-class" }],
  [
    "both another signer type",
    { family: "argent", kind: "non-stark-owner", ownerType: "0x2" },
    { family: "argent", kind: "non-stark-owner", ownerType: "0x2" },
  ],
  [
    "signer types differ",
    { family: "argent", kind: "non-stark-owner", ownerType: "0x2" },
    { family: "argent", kind: "non-stark-owner", ownerType: "0x3" },
  ],
  [
    "braavos with no stark signer",
    { family: "braavos", kind: "non-stark-owner", ownerType: null },
    { family: "braavos", kind: "non-stark-owner", ownerType: null },
  ],
  ["primary unreadable", "fails", owner("argent", ARGENT_031)],
  ["witness unreadable", owner("argent", ARGENT_031), "fails"],
];

/** The refusal or owner each pair of readings decides. */
export const computeVerdicts = async (): Promise<readonly object[]> => {
  const rows: object[] = [];
  for (const [name, primary, witness] of VERDICTS) {
    const { outcome } = await proveWith(
      (_urls, isWitness) => (isWitness ? witness : primary),
      "SN_MAIN",
    );
    rows.push({
      name,
      primary,
      witness,
      ...("error" in outcome
        ? { refusal: outcome.error }
        : { found: outcome, recordClassHash: recordClassHash(outcome) }),
    });
  }
  return rows;
};
