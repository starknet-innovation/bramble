/**
 * Read-only settings and support requests in the key-boundary scan: the
 * preferences read, the local diagnostics report, the feature-flag
 * snapshot, and the quantum protection messages. Each answers live for an extension page and must never carry key
 * material.
 */
import { extensionSender } from "./key-boundary-fixtures";
import type { KeyBoundaryMessage } from "./key-boundary-types";

/** Settings/support requests included in the exhaustive background message scan. */
export const SETTINGS_KEY_BOUNDARY_MESSAGES: readonly KeyBoundaryMessage[] = [
  { message: { type: "wallet.preferences" }, sender: extensionSender },
  { message: { type: "wallet.diagnostics" }, sender: extensionSender },
  { message: { type: "wallet.featureFlags" }, sender: extensionSender },
  {
    message: { key: "swap.enabled", type: "wallet.setFeatureFlagOverride", value: false },
    sender: extensionSender,
  },
  { message: { type: "wallet.clearFeatureFlagOverrides" }, sender: extensionSender },
  // Quantum protection (issue 1140): status, then prepare and execute. Each
  // answers with public keys, fees and hashes only.
  { message: { type: "wallet.quantumStatus" }, sender: extensionSender },
  {
    message: { scheme: 1, type: "wallet.quantumPrepare" },
    negative: "the harness vault has no post-quantum signers, so preparing is refused",
    sender: extensionSender,
  },
  {
    message: { preparationId: "x", type: "wallet.quantumExecute" },
    negative: "an unknown preparation id is refused before anything is signed",
    sender: extensionSender,
  },
  {
    message: { networkId: "SN_DEVNET", scheme: 1, type: "wallet.quantumCreate" },
    negative: "Devnet has no post-quantum class, so creating is refused before any write",
    sender: extensionSender,
  },
];
