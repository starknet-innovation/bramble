/**
 * Quantum protection lanes (issue 1140). Settings reads the effective
 * `pq.accounts` value so its row appears only while the flag is on; the
 * Quantum protection screen reads the active account's state from the chain.
 * A turn-on this panel is driving (signing, review, waiting for the chain) is
 * never overwritten by a status read, and a failed read shows "unknown". A
 * read that still finds the account off keeps the protection type picked here.
 */
import type { SidepanelWallet } from "../../runtime/runtime";
import type { RenderData } from "../rendering/render-cache";
import type { WalletView } from "../screens/views";

// Steps of a turn-on the panel owns; a background read must not replace them.
const DRIVING = new Set(["review", "signing", "submitted"]);

type QuantumState = RenderData["quantumProtection"];

// The background answers off and imported with scheme 1; the choice on screen
// is the user's, so a refresh of the same state keeps it.
const keepChoice = (shown: QuantumState, read: QuantumState): QuantumState =>
  (read.kind === "off" || read.kind === "imported") &&
  shown.kind === read.kind &&
  shown.scheme !== read.scheme
    ? { ...read, scheme: shown.scheme }
    : read;

/** Queues the Settings flag read or the Quantum protection status read. */
export const hydrateQuantum = (
  input: {
    readonly activeView: WalletView;
    readonly ambient: boolean;
    readonly cache: RenderData;
    readonly wallet: Pick<SidepanelWallet, "loadExperimentalFeatures" | "loadQuantumStatus">;
  },
  fill: <T>(load: () => Promise<T>, assign: (value: T) => void) => void,
): void => {
  const { activeView, cache, wallet } = input;
  if (input.ambient) return;
  if (activeView === "settings") {
    fill(
      () => wallet.loadExperimentalFeatures().then((features) => features.flags["pq.accounts"]),
      (shown) => {
        cache.quantumRowShown = shown === true;
      },
    );
  }
  if (activeView === "quantum-protection" && !DRIVING.has(cache.quantumProtection.kind)) {
    fill(
      () => wallet.loadQuantumStatus().catch((): QuantumState => ({ kind: "unknown" })),
      (state) => {
        if (DRIVING.has(cache.quantumProtection.kind)) return;
        cache.quantumProtection = keepChoice(cache.quantumProtection, state);
      },
    );
  }
};
