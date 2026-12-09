/**
 * The side-panel render cache: the single in-memory snapshot the paint loop
 * reads from. It is a plain UI-side mirror of data already fetched through the
 * permissioned runtime clients — it holds no secrets and is never persisted, so
 * it is safe to reset to the locked/empty state whenever the vault is locked.
 */

import type { WalletPreferences } from "@bramble/settings/preferences";
import type { ClassHashVerification } from "@bramble/starknet/class-hash-verify";
import type { SignabilityVerdict, WalletStatus } from "../../../popup/responses/responses";
import type { MultisigClient } from "../../journeys/multisig/multisig-runtime";
import type { ExperimentalFeaturesState } from "../../journeys/settings/experimental-features-runtime";
import type { QuantumProtectionState } from "../../journeys/settings/quantum-protection-ui";
import {
  STAKING_LOADING,
  type StakingState,
} from "../../journeys/staking/staking-directory-client";
import { type BalanceLoadingState, emptyStatus, type SidepanelWallet } from "../../runtime/runtime";
import type { ConnectedSitesState } from "../screens/support-flows";

// The price snapshot as the runtime client returns it; the cache's price fields
// derive from this so their types cannot drift from loadPrices.
type LoadedPrices = Awaited<ReturnType<SidepanelWallet["loadPrices"]>>;

// The activity snapshot as the runtime client returns it; the cache's activity
// fields derive from this so they cannot drift from loadActivity.
type LoadedActivity = Awaited<ReturnType<SidepanelWallet["loadActivity"]>>;

type LoadedMultisigs = Exclude<Awaited<ReturnType<MultisigClient["loadMultisigs"]>>, "error">;

/**
 * Everything a paint reads. Each field mirrors the resolved result of one
 * permissioned runtime call; view-scoped fields stay in their empty state until
 * the matching view hydrates. Types are derived from the runtime clients so the
 * cache can never drift from what those clients actually return.
 */
export type RenderData = {
  allowances: Awaited<ReturnType<SidepanelWallet["loadAllowances"]>>;
  staking: StakingState;
  multisigs: LoadedMultisigs;
  multisigsError: boolean;
  multisigsNetworkId: string | null;
  multisigClassDeclared: boolean | "error" | null;
  multisigBalanceId: string | null;
  multisigBalances: Awaited<ReturnType<MultisigClient["loadBalances"]>> | BalanceLoadingState;
  // `{ loading: true }` until the first read for the current scope lands, so
  // "not read yet" never renders as a failed read (issue 795).
  balances: Awaited<ReturnType<SidepanelWallet["loadBalances"]>> | BalanceLoadingState;
  chart: readonly number[];
  // The token id the chart belongs to. The chart is one slot shared by every
  // token detail screen, so it is drawn only for the token it was read for
  // (Sherlock 210).
  chartTokenId: string | null;
  classHashVerification: Awaited<ReturnType<SidepanelWallet["loadClassHashVerification"]>>;
  connectedSites: ConnectedSitesState;
  experimentalFeatures: ExperimentalFeaturesState;
  quantumProtection: QuantumProtectionState;
  /** Whether Settings lists Quantum protection (the `pq.accounts` flag is on). */
  quantumRowShown: boolean;
  deployment: boolean | null;
  // NFT lanes: indexer candidates and explicit watches, each
  // re-proved on-chain, merged into the gallery snapshot.
  discoveredNfts: Awaited<ReturnType<SidepanelWallet["discoverNfts"]>>["nfts"];
  indexedNfts: Awaited<ReturnType<SidepanelWallet["discoverNfts"]>>["nfts"];
  // How complete the indexer said its list was; "none" until it answers.
  nftCoverage: Awaited<ReturnType<SidepanelWallet["discoverNfts"]>>["coverage"];
  watchedNfts: Awaited<ReturnType<SidepanelWallet["loadWatchedNfts"]>>;
  signability: SignabilityVerdict | null;
  pending: Awaited<ReturnType<SidepanelWallet["loadPendingApprovals"]>>;
  preferences: WalletPreferences | null;
  changes: LoadedPrices["changes"];
  prices: LoadedPrices["prices"];
  priceAsOf: LoadedPrices["asOf"];
  priceStale: LoadedPrices["stale"];
  status: WalletStatus;
  transactions: LoadedActivity["entries"];
  historyUnavailable: LoadedActivity["historyUnavailable"];
  relays: LoadedActivity["relays"];
};

/**
 * Empty account-scoped activity lane used during account/network switches so
 * transactions and degraded-history state never flash under another account.
 */
const emptyActivityCache = (): Pick<
  RenderData,
  "historyUnavailable" | "relays" | "transactions"
> => ({
  historyUnavailable: false,
  relays: [],
  transactions: [],
});

/**
 * Empty account-scoped NFT lanes used on account/network switches so an old
 * gallery never flashes while fresh ownership proofs are in flight.
 */
const emptyNftCache = (): Pick<
  RenderData,
  "discoveredNfts" | "indexedNfts" | "nftCoverage" | "watchedNfts"
> => ({
  discoveredNfts: [],
  indexedNfts: [],
  nftCoverage: "none",
  watchedNfts: [],
});

/**
 * Applies a freshly loaded status and clears account-scoped render data when
 * the active signer or network changed. The precise change is returned so a
 * signer handoff can retain a selected contract-account portfolio while a
 * network switch still leaves it.
 */
export const updateRenderScope = (
  cache: RenderData,
  status: WalletStatus,
): "account" | "network" | null => {
  const accountChanged = cache.status.activeAccountId !== status.activeAccountId;
  const networkChanged = cache.status.networkId !== status.networkId;
  const changed = accountChanged || networkChanged;
  Object.assign(cache, {
    status,
    ...(changed
      ? {
          ...emptyActivityCache(),
          ...emptyNftCache(),
          balances: { loading: true },
          staking: STAKING_LOADING,
          multisigBalanceId: null,
          multisigBalances: { loading: true },
          deployment: null,
          signability: null,
          multisigClassDeclared: null,
          multisigsError: false,
          quantumProtection: { kind: "loading" },
          ...(networkChanged ? { multisigsNetworkId: null } : {}),
        }
      : {}),
  });
  return networkChanged ? "network" : accountChanged ? "account" : null;
};

/**
 * A fresh render cache in the locked/empty state. `balances` and
 * `multisigBalances` start as loading, not as an error: with no snapshot yet the home screen shows its
 * loading shell until real balances hydrate, and only a read that actually
 * failed renders the failed-load panel. Every list starts empty and every
 * optional value null. Used to prime the cache at boot and to reset it on lock.
 */
export const emptyRenderCache = (): RenderData => ({
  // Not yet read: the screen shows no count and no "none found".
  allowances: { entries: [], loading: true, notices: [], unavailable: false },
  staking: STAKING_LOADING,
  multisigs: { intents: [], multisigs: [] },
  multisigsError: false,
  multisigsNetworkId: null,
  multisigClassDeclared: null,
  multisigBalanceId: null,
  multisigBalances: { loading: true },
  balances: { loading: true },
  chart: [],
  chartTokenId: null,
  classHashVerification: null,
  connectedSites: "loading",
  experimentalFeatures: "loading",
  quantumProtection: { kind: "loading" },
  quantumRowShown: false,
  deployment: null,
  signability: null,
  ...emptyActivityCache(),
  ...emptyNftCache(),
  pending: [],
  changes: {},
  preferences: null,
  prices: {},
  priceAsOf: null,
  priceStale: false,
  status: emptyStatus(),
});

/**
 * The on-chain class-hash verdict to display for the given active account: the
 * cached verification only when it was resolved for that same account, else
 * null (the still-verifying state). Gating on the account id at read time is
 * what guarantees a verdict is never shown under a different account's class
 * hash — neither the stale value left behind across an account switch (the
 * cache is not reset synchronously) nor a slow verification that resolved for
 * an account the user has already left. Fail-safe: anything but an exact
 * account-id match reads as pending, never as another account's "verified".
 */
export const verificationForAccount = (
  cached: RenderData["classHashVerification"],
  activeAccountId: string | null,
): ClassHashVerification | null =>
  cached && cached.accountId === activeAccountId ? cached.verification : null;
