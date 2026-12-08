import type { QuantumProtectionState } from "@bramble/wallet-ui/lab";
import { argentSoftwareAccount, softwareAccount, statusFor } from "../fixtures/fixtures";
import { journeyPreferences } from "../fixtures/journey-fixtures";
import { walletDashboard } from "../runtime/scenario-dashboard";
import type { ScenarioCheckpoint, WalletScenario } from "../runtime/types";

// Sepolia: the only network with a declared post-quantum class today.
const onSepolia = (account: typeof softwareAccount) => {
  const sepolia = {
    ...account,
    id: account.id.replace("SN_MAIN:", "SN_SEPOLIA:"),
    networkId: "SN_SEPOLIA" as const,
  };
  const status = statusFor(sepolia);
  return {
    ...status,
    accounts: [sepolia],
    network: "Starknet Sepolia",
    networkId: "SN_SEPOLIA" as const,
  };
};

const screen =
  (quantumProtection: QuantumProtectionState, account = softwareAccount, sepolia = true) =>
  () =>
    walletDashboard({
      preferences: journeyPreferences,
      quantumProtection,
      status: sepolia ? onSepolia(account) : statusFor(account),
      view: "quantum-protection",
    });

const checkpoints: readonly ScenarioCheckpoint[] = [
  {
    content: screen({ kind: "off", scheme: 1 }),
    id: "quantum-off",
    label: "Turn on (hash-based)",
    narrative:
      "A Bramble account offers protection with the hash-based scheme chosen and the STRK to keep for fees.",
    state: { scheme: "SLH-DSA" },
  },
  {
    content: screen({ kind: "off", scheme: 2 }),
    id: "quantum-off-falcon",
    label: "Turn on (lattice-based)",
    narrative: "Choosing Falcon-512 asks for more STRK to keep for fees.",
    state: { scheme: "Falcon-512" },
  },
  {
    content: screen({ kind: "signing", scheme: 1 }),
    id: "quantum-signing",
    label: "Signing",
    narrative: "SLH-DSA signing takes seconds; the choice and the button are disabled meanwhile.",
    state: { signing: true },
  },
  {
    content: screen({
      fee: { overallFee: "1000000000000000000", unit: "FRI" },
      kind: "review",
      preparationId: "SN_SEPOLIA:0x1:1",
      scheme: 1,
    }),
    id: "quantum-review",
    label: "Review fee",
    narrative: "The fee is estimated once and frozen with the calls; Turn on submits exactly that.",
    state: { review: true },
  },
  {
    content: screen({ kind: "submitted", scheme: 1 }),
    id: "quantum-submitted",
    label: "Waiting for the network",
    narrative:
      "Sent; the screen says protected only once the chain shows the new class and scheme.",
    state: { submitted: true },
  },
  {
    content: screen({ kind: "on", scheme: 1 }),
    id: "quantum-on",
    label: "Protected",
    narrative: "Shown only after the chain reports the protected class and the scheme.",
    state: { protected: true },
  },
  {
    content: screen({ kind: "unknown" }),
    id: "quantum-unknown",
    label: "Status unknown",
    narrative: "A lost reply is never reported as failed or offered as a blind retry.",
    state: { reply: "lost" },
  },
  {
    content: screen({ kind: "imported", scheme: 1 }, argentSoftwareAccount),
    id: "quantum-imported",
    label: "Imported Argent or Braavos",
    narrative:
      "Imported accounts can't turn protection on in place; Create protected account opens Deploy.",
    state: { family: "argent" },
  },
  {
    content: screen({ kind: "unavailable" }, softwareAccount, false),
    id: "quantum-unavailable",
    label: "Not on this network",
    narrative: "Mainnet has no declared class yet, so nothing is offered.",
    state: { network: "SN_MAIN" },
  },
];

/** Quantum protection (issue 1140), behind the pq.accounts flag. */
export const quantumScenario: WalletScenario = {
  checkpoints,
  description: "Post-quantum signatures for an account: turn on, scheme choice, and refusals.",
  id: "quantum-protection",
  surface: "sidepanel",
  title: "Quantum protection",
  views: ["quantum-protection"],
};
