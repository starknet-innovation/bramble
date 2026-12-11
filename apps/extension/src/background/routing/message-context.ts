/**
 * Runtime router context: the fully wired collaborator bundle every background
 * message handler receives, and the named options callers use to override any
 * part of it. Kept beside the router rather than inside it so `messages.ts`
 * stays a dispatch table.
 */

import {
  memoryNostrCoordinationStore,
  type NostrCoordinationStore,
} from "@bramble/multisig/coordination";
import { type MultisigStore, memoryMultisigStore } from "@bramble/multisig/repository";
import { DEFAULT_ORIGIN_GUARD, type OriginGuard } from "@bramble/permissions/blocklist";
import { memoryOriginHistory, type OriginHistoryStore } from "@bramble/permissions/origin-history";
import type { PhishingFeedHealth } from "@bramble/permissions/phishing-feed";
import { type PriceService, unavailablePriceService } from "@bramble/portfolio/prices";
import type { MultisigStrk20Store } from "@bramble/privacy/multisig-strk20-store";
import type { WalletPreferencesStore } from "@bramble/settings/preferences";
import { type ActivityLog, memoryActivityLog, systemClock } from "@bramble/transactions/activity";
import { type AllowanceStore, memoryAllowanceStore } from "@bramble/transactions/allowance-store";
import { type SwapService, unavailableSwapService } from "@bramble/transactions/avnu";
import {
  memoryRelaySignatureLog,
  type RelaySignatureLog,
} from "@bramble/transactions/relay-signatures";
import type { StakingNetworkTable } from "@bramble/transactions/staking-networks";
import {
  guardDeployments,
  memoryPendingDeployments,
  type PendingDeployments,
} from "../accounts/pending-deployments";
import { withPostQuantumSigning } from "../accounts/post-quantum-signing";
import type { QuantumChainRead } from "../accounts/pq-guard";
import type { WalletStatusReader } from "../accounts/wallet-reader";
import { notifyApprovalsChanged } from "../approvals/approval-notifier";
import { type ApprovalQueue, createApprovalQueue } from "../approvals/approvals";
import type { SidePanelNotice } from "../approvals/side-panel-notice-ops";
import {
  createSignatureWaiters,
  releaseWaitersOnApprovalDrop,
  type SignatureWaiters,
} from "../approvals/signature-waiters";
import { bundledFeatureFlags, type FeatureFlagReader } from "../flags/feature-flag-client";
import {
  createLedgerSignQueue,
  type LedgerSignQueue,
  type LedgerSignQueueTimeout,
} from "../ledger/ledger-sign-queue";
import {
  type ArgentMultisigDeploymentReviews,
  createArgentMultisigDeploymentReviews,
} from "../multisig/multisig-deployment-reviews";
import type { NostrRelayTransport } from "../multisig/nostr-relay";
import type { PqDiscoveryDeps } from "../onboarding/pq-discovery";
import {
  createRecoveryDiscoveryCache,
  type RecoveryDiscoveryCache,
} from "../onboarding/recovery-cache";
import {
  type BalanceSnapshotStore,
  memoryBalanceSnapshotStore,
} from "../portfolio/balance-snapshots";
import type { NftSnapshotStore } from "../portfolio/nft-snapshots";
import {
  createStrk20JobRegistry,
  type Strk20JobRegistry,
} from "../privacy/strk20-preparation-jobs";
import type { SponsoredShieldDeps } from "../privacy/strk20-sponsored-shield";
import {
  createStrk20WalletPreparationStore,
  type Strk20WalletPreparationStore,
} from "../privacy/strk20-wallet-preparations";
import {
  type MultisigOriginGrantStore,
  memoryMultisigGrantStore,
} from "../provider/multisig-grants";
import { createWatchAssetAdmission, type WatchAssetAdmission } from "../provider/watch-asset";
import { defaultRuntimeRpc, type RuntimeRpc } from "../runtime/runtime-rpc";
import {
  type ActiveStateCoordinator,
  createActiveStateCoordinator,
  unavailablePreferencesStore,
} from "../runtime/runtime-state";
import type { UnlockSession } from "../runtime/session";
import { inertUpdateReady, type UpdateReady } from "../runtime/update-ready";
import type { StakingRouting } from "../staking/staking-ops";
import { createStakingPreparationStore } from "../staking/staking-preparations";
import {
  createSwapPreparationStore,
  type SwapPreparationStore,
} from "../transactions/swap-preparations";
import type { ExtensionIdentity } from "./senders";

/**
 * Everything the runtime router hands to a sub-handler.
 */
export type RouterContext = {
  readonly pqChain?: PqDiscoveryDeps["pqChain"];
  readonly activeStateCoordinator: ActiveStateCoordinator;
  readonly activity: ActivityLog;
  readonly allowanceStore: AllowanceStore;
  readonly approvals: ApprovalQueue;
  readonly balanceSnapshots: BalanceSnapshotStore;
  readonly extension: ExtensionIdentity;
  readonly featureFlags: FeatureFlagReader;
  readonly guard: OriginGuard;
  readonly ledgerSignQueue: LedgerSignQueue;
  readonly multisigDeploymentReviews: ArgentMultisigDeploymentReviews;
  readonly multisigStore: MultisigStore;
  readonly multisigGrants: MultisigOriginGrantStore;
  readonly nostrCoordinationStore: NostrCoordinationStore;
  readonly nftSnapshots?: NftSnapshotStore;
  readonly nostrRelayTransport?: NostrRelayTransport;
  readonly now: () => number;
  readonly originHistory: OriginHistoryStore;
  readonly phishingFeedHealth?: () => PhishingFeedHealth;
  readonly preferencesStore: WalletPreferencesStore;
  readonly prices: PriceService;
  readonly recoveryDiscovery: RecoveryDiscoveryCache;
  /** Accounts whose deploy may be in flight; every deploy route consults it. */
  readonly pendingDeployments: PendingDeployments;
  readonly relaySignatures: RelaySignatureLog;
  readonly runtimeRpc: RuntimeRpc;
  readonly session: UnlockSession;
  readonly staking: StakingRouting;
  readonly swap: SwapService;
  readonly swapPreparations: SwapPreparationStore;
  readonly strk20Jobs: Strk20JobRegistry;
  readonly strk20MultisigStore?: MultisigStrk20Store;
  readonly strk20Preparations: Strk20WalletPreparationStore;
  readonly sidePanelLearning?: SidePanelNotice;
  readonly sponsoredShield?: SponsoredShieldDeps;
  readonly updates: UpdateReady;
  readonly waiters: SignatureWaiters;
  readonly wallet: WalletStatusReader;
  readonly watchAssetAdmission: WatchAssetAdmission;
};

/**
 * Named optional collaborators for {@link createMessageHandler}.
 */
export type MessageHandlerOptions = {
  readonly pqChain?: PqDiscoveryDeps["pqChain"];
  /** The signing policy's chain read (its reconcile); production read otherwise. */
  readonly quantumChain?: QuantumChainRead;
  readonly activeStateCoordinator?: ActiveStateCoordinator;
  readonly activity?: ActivityLog;
  readonly allowanceStore?: AllowanceStore;
  readonly approvals?: ApprovalQueue;
  readonly balanceSnapshots?: BalanceSnapshotStore;
  /** Remote feature-flag reader; defaults to the bundled flag values. */
  readonly featureFlags?: FeatureFlagReader;
  readonly ledgerSignQueue?: LedgerSignQueue;
  readonly multisigDeploymentReviews?: ArgentMultisigDeploymentReviews;
  readonly multisigStore?: MultisigStore;
  readonly multisigGrants?: MultisigOriginGrantStore;
  readonly nostrCoordinationStore?: NostrCoordinationStore;
  readonly nftSnapshots?: NftSnapshotStore;
  readonly nostrRelayTransport?: NostrRelayTransport;
  /**
   * Wall-clock reader used to age transaction observation windows. Injected so
   * reconciliation is deterministic under test; defaults to the system clock.
   */
  readonly now?: () => number;
  readonly originGuard?: OriginGuard;
  readonly originHistory?: OriginHistoryStore;
  /** Durable pending-deployment store; defaults to an in-memory one. */
  readonly pendingDeployments?: PendingDeployments;
  /** How current the live phishing list is, for support diagnostics; absent reports none. */
  readonly phishingFeedHealth?: () => PhishingFeedHealth;
  readonly preferencesStore?: WalletPreferencesStore;
  readonly prices?: PriceService;
  readonly recoveryDiscovery?: RecoveryDiscoveryCache;
  /** Signed OutsideExecution messages for Activity; in memory when absent. */
  readonly relaySignatures?: RelaySignatureLog;
  readonly runtimeRpc?: RuntimeRpc;
  readonly session?: UnlockSession;
  /** Staking table override for tests; production uses the bundled one. */
  readonly stakingNetworks?: StakingNetworkTable;
  readonly swap?: SwapService;
  readonly swapPreparations?: SwapPreparationStore;
  /**
   * Tracked-job registry for proofs that outlive one runtime request. The
   * entrypoint supplies one wired to the worker keepalive; the default keeps
   * jobs but relies on the panel's polls alone to hold the worker open.
   */
  readonly strk20Jobs?: Strk20JobRegistry;
  readonly strk20MultisigStore?: MultisigStrk20Store;
  readonly strk20Preparations?: Strk20WalletPreparationStore;
  /** The one-time "opens as a popup" notice (#690); absent, it is never due. */
  readonly sidePanelLearning?: SidePanelNotice;
  /** Sponsored first-shield relay table and transport (#789); the bundled table is off. */
  readonly sponsoredShield?: SponsoredShieldDeps;
  readonly updates?: UpdateReady;
  /**
   * Held-response registry the router parks deferred sign requests in. The
   * entrypoint supplies the instance its worker keepalive watches; the default
   * keeps one private to this context, which is all a unit test needs.
   */
  readonly waiters?: SignatureWaiters;
  readonly watchAssetAdmission?: WatchAssetAdmission;
};

// Abandon a parked sign after a generous timeout interval.
const LEDGER_SIGN_TIMEOUT: LedgerSignQueueTimeout = {
  ms: 300_000,
  schedule: (onElapsed, ms) => {
    const handle = setTimeout(onElapsed, ms);
    return () => clearTimeout(handle);
  },
};

const runtimeLedgerSignQueue = (
  provided: LedgerSignQueue | undefined,
  session: UnlockSession,
): LedgerSignQueue =>
  provided ??
  createLedgerSignQueue(notifyApprovalsChanged, LEDGER_SIGN_TIMEOUT, () =>
    session.isUnlocked() ? session.generation() : null,
  );

// The staking table is overridden only in tests; production uses the bundled one.
const stakingRoutingFor = (networks: StakingNetworkTable | undefined): StakingRouting => ({
  ...(networks ? { networks } : {}),
  preparations: createStakingPreparationStore(),
});

const strk20PreparationsFor = (
  provided: Strk20WalletPreparationStore | undefined,
): Strk20WalletPreparationStore => provided ?? createStrk20WalletPreparationStore();

const strk20JobsFor = (
  provided: Strk20JobRegistry | undefined,
  now: () => number,
): Strk20JobRegistry => provided ?? createStrk20JobRegistry({ now });

const activeStateCoordinatorFor = (
  provided: ActiveStateCoordinator | undefined,
): ActiveStateCoordinator => provided ?? createActiveStateCoordinator();

const multisigDeploymentReviewsFor = (
  provided: ArgentMultisigDeploymentReviews | undefined,
): ArgentMultisigDeploymentReviews => provided ?? createArgentMultisigDeploymentReviews();

const nostrCoordinationStoreFor = (
  provided: NostrCoordinationStore | undefined,
): NostrCoordinationStore => provided ?? memoryNostrCoordinationStore();

const watchAssetAdmissionFor = (provided: WatchAssetAdmission | undefined): WatchAssetAdmission =>
  provided ?? createWatchAssetAdmission();

const featureFlagsFor = (provided: FeatureFlagReader | undefined): FeatureFlagReader =>
  provided ?? bundledFeatureFlags;

const balanceSnapshotsFor = (provided: BalanceSnapshotStore | undefined): BalanceSnapshotStore =>
  provided ?? memoryBalanceSnapshotStore();

const phishingFeedHealthFor = (
  health: (() => PhishingFeedHealth) | undefined,
): Pick<RouterContext, "phishingFeedHealth"> => (health ? { phishingFeedHealth: health } : {});

const strk20MultisigStoreFor = (
  provided: RouterContext["strk20MultisigStore"],
): Pick<RouterContext, "strk20MultisigStore"> | Record<string, never> =>
  provided ? { strk20MultisigStore: provided } : {};

const nftSnapshotsFor = (
  provided: NftSnapshotStore | undefined,
): Pick<RouterContext, "nftSnapshots"> | Record<string, never> =>
  provided ? { nftSnapshots: provided } : {};

const nostrRelayTransportFor = (
  provided: NostrRelayTransport | undefined,
): Pick<RouterContext, "nostrRelayTransport"> | Record<string, never> =>
  provided ? { nostrRelayTransport: provided } : {};

const recoveryDiscoveryFor = (
  provided: RecoveryDiscoveryCache | undefined,
): RecoveryDiscoveryCache => provided ?? createRecoveryDiscoveryCache();

// Split from the context literal so the router's own cognitive-complexity
// budget stays within the gate; a caller-supplied registry (the entrypoint's)
// is watched by that caller's worker keepalive, so the default is only for
// tests that do not wire one.
const waitersFor = (provided: SignatureWaiters | undefined): SignatureWaiters =>
  provided ?? createSignatureWaiters();

// Inert when no browser runtime is wired (tests, tooling): never restarts.
const updatesFor = (updates: UpdateReady | undefined): UpdateReady => updates ?? inertUpdateReady;

// The activity log, the pending-deployment store, and the RPC wrapped so every
// deploy-capable submission refuses during a sponsored attempt's hold (issue 431).
const deployGuardedRuntime = (
  options: MessageHandlerOptions,
): Pick<RouterContext, "activity" | "pendingDeployments" | "runtimeRpc"> => {
  const activity = options.activity ?? memoryActivityLog();
  const pendingDeployments = options.pendingDeployments ?? memoryPendingDeployments();
  const runtimeRpc = guardDeployments(options.runtimeRpc ?? defaultRuntimeRpc, {
    activity,
    now: options.now ?? systemClock,
    pendingDeployments,
  });
  return { activity, pendingDeployments, runtimeRpc };
};

const sidePanelLearningFor = (
  learner: SidePanelNotice | undefined,
): Pick<RouterContext, "sidePanelLearning"> => (learner ? { sidePanelLearning: learner } : {});

// An unwired relay log keeps records for this worker's lifetime only.
const relaySignaturesFor = (log: RelaySignatureLog | undefined): RelaySignatureLog =>
  log ?? memoryRelaySignatureLog();

// The signing policy's chain read when a caller supplies one (tests); production otherwise.
const quantumChainFor = (
  chain: QuantumChainRead | undefined,
): { readonly chain?: QuantumChainRead } => (chain ? { chain } : {});

/**
 * Resolves every optional collaborator into the fully wired router context.
 * Absent collaborators fall back to in-memory or explicitly-unavailable
 * defaults, never to a silently permissive one.
 *
 * The approval queue and the waiter registry are bound together here: an
 * approval swept by the queue's TTL frees an admission slot, so the dapp
 * response parked behind it must be released in the same step, or the
 * unbounded growth the caps exist to prevent simply moves into the registry.
 * The binding is applied to a caller-supplied queue too, so the entrypoint's
 * own queue is never left unbound.
 */

export const routerContext = (
  wallet: WalletStatusReader,
  extension: ExtensionIdentity,
  options: MessageHandlerOptions,
  session: UnlockSession,
): RouterContext => {
  const approvals = options.approvals ?? createApprovalQueue();
  const waiters = waitersFor(options.waiters);
  const now = options.now ?? systemClock;
  releaseWaitersOnApprovalDrop(approvals, waiters, notifyApprovalsChanged);
  const guarded = deployGuardedRuntime(options);
  const { activity, pendingDeployments } = guarded;
  const preferencesStore = options.preferencesStore ?? unavailablePreferencesStore;
  const runtimeRpc = withPostQuantumSigning(
    guarded.runtimeRpc,
    {
      now,
      preferencesStore,
      wallet,
      ...quantumChainFor(options.quantumChain),
    },
    session,
  );
  return {
    activeStateCoordinator: activeStateCoordinatorFor(options.activeStateCoordinator),
    activity,
    allowanceStore: options.allowanceStore ?? memoryAllowanceStore(),
    approvals,
    balanceSnapshots: balanceSnapshotsFor(options.balanceSnapshots),
    extension,
    featureFlags: featureFlagsFor(options.featureFlags),
    guard: options.originGuard ?? DEFAULT_ORIGIN_GUARD,
    ledgerSignQueue: runtimeLedgerSignQueue(options.ledgerSignQueue, session),
    multisigDeploymentReviews: multisigDeploymentReviewsFor(options.multisigDeploymentReviews),
    multisigStore: options.multisigStore ?? memoryMultisigStore(),
    multisigGrants: options.multisigGrants ?? memoryMultisigGrantStore(),
    nostrCoordinationStore: nostrCoordinationStoreFor(options.nostrCoordinationStore),
    ...nftSnapshotsFor(options.nftSnapshots),
    ...nostrRelayTransportFor(options.nostrRelayTransport),
    now,
    originHistory: options.originHistory ?? memoryOriginHistory(),
    pendingDeployments,
    ...phishingFeedHealthFor(options.phishingFeedHealth),
    preferencesStore,
    prices: options.prices ?? unavailablePriceService,
    recoveryDiscovery: recoveryDiscoveryFor(options.recoveryDiscovery),
    relaySignatures: relaySignaturesFor(options.relaySignatures),
    pqChain: options.pqChain,
    runtimeRpc,
    session,
    staking: stakingRoutingFor(options.stakingNetworks),
    swap: options.swap ?? unavailableSwapService,
    swapPreparations: options.swapPreparations ?? createSwapPreparationStore(),
    strk20Jobs: strk20JobsFor(options.strk20Jobs, now),
    ...strk20MultisigStoreFor(options.strk20MultisigStore),
    strk20Preparations: strk20PreparationsFor(options.strk20Preparations),
    ...sidePanelLearningFor(options.sidePanelLearning),
    ...(options.sponsoredShield ? { sponsoredShield: options.sponsoredShield } : {}),
    updates: updatesFor(options.updates),
    waiters,
    wallet,
    watchAssetAdmission: watchAssetAdmissionFor(options.watchAssetAdmission),
  };
};
