package org.bramble.wallet

import android.content.SharedPreferences
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.AccountGroup
import org.bramble.core.AccountRecord
import org.bramble.core.CoreException
import org.bramble.core.DeploymentState
import org.bramble.core.InternalException
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.SecurityStatus
import org.bramble.core.Signability
import org.bramble.core.Strk20ShieldPlan
import org.bramble.core.TransferPlan
import org.bramble.core.WalletCore
import org.bramble.core.WalletStatus
import org.bramble.wallet.browser.DappRequestSink
import org.bramble.wallet.design.BrambleCopy
import org.bramble.wallet.design.ThemeChoice
import org.bramble.wallet.ledger.LedgerSigner
import org.bramble.wallet.security.BiometricVault

/**
 * UI state over the Rust `WalletCore`, mirroring the iOS `WalletStore`. Everything secret stays in
 * the core: this holds public account metadata, and a new recovery phrase only while onboarding
 * shows and verifies it ([pendingBackup]), cleared when onboarding finishes or the app locks.
 * The biometric wrap secret passes through only inside [unlockWithBiometric] and
 * [enableBiometric], and is zero-filled before they return.
 *
 * Main-thread only. Core calls run on `Dispatchers.Default`; every action checks its
 * [SessionGuard] ticket after each call, so a lock that lands while PBKDF2 is running wins: the
 * late result is dropped and the core is locked again (see `docs/android-parity.md`, T3). The core
 * enforces backoff and the idle lock itself (`docs/vault-security.md` §4); the store only mirrors
 * them so the screens stay honest.
 */
class WalletStore(
    private val core: WalletCore,
    /** Non-secret preferences (network, theme); written by `WalletStoreSettings.kt`. */
    internal val prefs: SharedPreferences,
    /** The biometric slot's Keystore half; used by this file and `WalletStoreBiometrics.kt` only. */
    internal val biometrics: BiometricVault,
    /** Main-thread scope that outlives screens: background locks, the idle timer, clipboard expiry. */
    val appScope: CoroutineScope,
    /** Where the portfolio's public caches live (`noBackupFilesDir/portfolio`). */
    portfolioDirectory: java.io.File,
    /** The core's remote flag client over the vault directory, read through [flags]. */
    featureFlags: org.bramble.core.FeatureFlagsInterface,
) {
    /** The lock epoch every action checks; shared with `WalletStoreBiometrics.kt`. */
    internal val session = SessionGuard()

    /** Runs core calls off the main thread under [session]; shared with `WalletStoreBiometrics.kt`. */
    internal val calls = CoreCalls(core, appScope, session, ::relocked)

    /**
     * Prices, tracked tokens, the one balance read, and the account's one activity list (the core's
     * log), for Home, Activity and Send (mobile/docs/portfolio-activity.md).
     */
    val portfolio =
        org.bramble.wallet.portfolio
            .PortfolioStore(
                portfolioDirectory,
                core.activityBook(),
                core::explorerFallbackAllowed,
                relayRows = core::relaySignatures,
                relayRefresh = core::relaySignatureRefresh,
            )

    /** Remote feature flags, refreshed while the app is in the foreground ([FeatureFlagStore]). */
    val flags = FeatureFlagStore(featureFlags, org.bramble.wallet.portfolio.BoundedHttp, portfolio.clock, appScope)

    /** For the discovery scan's sans-IO steps (`RecoveryScanDriver`); restoring goes through [accountCall]. */
    internal val walletCore: WalletCore get() = core

    /** The bounded recovery reads in production. Instrumented tests can use an offline node. */
    internal var recoveryTransport: RpcTransport = LiveRpcTransport()
        set(value) {
            check(BuildConfig.DEBUG) { "the recovery transport is fixed in a release build" }
            field = value
        }

    /** Whether a vault exists on disk, tracked here so `lock()` never waits on the core mutex. */
    internal var vaultWritten = core.status() != WalletStatus.NO_WALLET

    /** Shows the unlock screen at the core's idle deadline (the core refuses work past it anyway). */
    private var idleTimer: Job? = null

    /**
     * The session's open-plan registry: every transfer plan a flow opens (Send, Swap, staking, a
     * dapp invoke, the recovery action), voided by [lock] in the same call (defence in depth: the
     * core voids them on any lock too). Session state, not a journey's: it is how a lock reaches a
     * plan whose flow's ViewModel is only cleared a frame later, after its entry leaves the
     * composition. Each flow still closes its own plan when it ends.
     */
    internal val plans = mutableListOf<TransferPlan>()

    /** Open STRK20 shield plans, voided on lock like [plans]. */
    internal val shieldPlans = mutableListOf<Strk20ShieldPlan>()

    /**
     * Chain reads for deployment state, deployment and activity observation. HTTPS in the app;
     * instrumented tests swap in an offline fixture node before the wallet opens. Replaceable
     * only in a debug build; a release build refuses.
     */
    internal var rpc = RpcClient()
        set(value) {
            check(BuildConfig.DEBUG) { "the chain transport is fixed in a release build" }
            field = value
        }

    internal val mutableDeployment = MutableStateFlow<DeploymentState>(DeploymentState.UNKNOWN)

    /**
     * The core's judgement of the active account's deployment (`WalletStoreDeploy.kt`), for the
     * Deploy account screen and the privacy gates. `UNKNOWN` until read, after a lock and on
     * account switch.
     */
    val deployment: StateFlow<DeploymentState> = mutableDeployment.asStateFlow()

    internal val mutableSignability = MutableStateFlow<Signability?>(null)

    /**
     * Home's read-only verdict for the active account (`WalletStoreRecovery.kt`): advisory, as the
     * extension's. Null until read, after a lock and on account or network switch.
     */
    val signability: StateFlow<Signability?> = mutableSignability.asStateFlow()

    /** When each observed activity record was last read (wall ms), for the extension's cadence. */
    internal val observedAtMs = mutableMapOf<String, ULong>()

    /** Ticks [observeActivity] while the wallet is open (WalletStoreSend.kt); cancelled on lock. */
    internal var observationTicker: Job? = null

    private val _route = MutableStateFlow<Route>(if (vaultWritten) Route.LOCKED else Route.ONBOARDING)

    /** The top-level screen; in memory only, and back to [Route.LOCKED] on every lock. */
    val route: StateFlow<Route> = _route.asStateFlow()

    private val _accounts = MutableStateFlow(AccountsSnapshot())

    /** The account state as last read from the core; emptied on lock and before each entry. */
    val accounts: StateFlow<AccountsSnapshot> = _accounts.asStateFlow()

    /** This network's accounts as the core renders them (name, label, type, group); `accounts.value`. */
    val records: List<AccountRecord> get() = _accounts.value.records

    /** Every network's accounts, for group membership lists; `accounts.value`. */
    val allRecords: List<AccountRecord> get() = _accounts.value.allRecords

    /** The vault's account groups (folders), as last read from the core; `accounts.value`. */
    val groups: List<AccountGroup> get() = _accounts.value.groups

    /** The vault's one active account (on this network once [enterWallet] has run); `accounts.value`. */
    val activeRecord: AccountRecord? get() = _accounts.value.active

    private val _onboardingGeneration = MutableStateFlow(0)

    /**
     * Bumped when a lock lands before any vault exists. Root keys the onboarding flow on it, so a
     * typed recovery phrase or passphrase is disposed with the flow instead of surviving the lock.
     */
    val onboardingGeneration: StateFlow<Int> = _onboardingGeneration.asStateFlow()

    /** False while the portfolio's last balance read failed. */
    val networkHealthy: Boolean get() = portfolio.balanceError == null

    /** True while a core call runs ([CoreCalls]); the screens disable their actions on it. */
    val busy: StateFlow<Boolean> = calls.busy

    internal var browserRequests: DappRequestSink? = null
        private set

    /** One browser session for the current wallet and its portfolio preferences. */
    internal val dappRequests: DappRequestSink
        get() =
            browserRequests?.takeIf { it.tokens === portfolio.preferences }
                ?: DappRequestSink(core, portfolio.preferences).also { browserRequests = it }

    internal val mutablePendingBackup = MutableStateFlow(emptyList<String>())

    /**
     * Words of a just-created wallet, or of one whose backup is still pending (revealed through
     * the core's password-checked path); never persisted, cleared on finish or lock.
     */
    val pendingBackup: StateFlow<List<String>> = mutablePendingBackup.asStateFlow()

    /**
     * What the store's actions want shown, for the activity's [AppViewModel] (its only consumer).
     * Unlimited, so an event raised while no activity is collecting waits for the next one.
     */
    internal val events = Channel<StoreEvent>(Channel.UNLIMITED)

    internal val mutableNetwork =
        MutableStateFlow<NetworkId>(
            NetworkPreference.fromStored(prefs.getString(NetworkPreference.KEY, null)),
        )

    /** The selected network, from the non-secret `network` preference. */
    val network: StateFlow<NetworkId> = mutableNetwork.asStateFlow()

    internal val mutableTheme =
        MutableStateFlow<ThemeChoice>(
            ThemeChoice.fromStored(prefs.getString(ThemeChoice.STORAGE_KEY, null)),
        )

    /** The appearance choice, from the non-secret theme preference. */
    val theme: StateFlow<ThemeChoice> = mutableTheme.asStateFlow()

    internal val mutableSecurity = MutableStateFlow<SecurityStatus>(core.securityStatus())

    /** Lock, backoff and biometric state from the core. Passive: reading it never renews the session. */
    val security: StateFlow<SecurityStatus> = mutableSecurity.asStateFlow()

    internal val mutableRetryAtElapsedMs = MutableStateFlow(0L)

    /** `elapsedRealtime` at which the next passphrase attempt is allowed; 0 when it is now. */
    val retryAtElapsedMs: StateFlow<Long> = mutableRetryAtElapsedMs.asStateFlow()

    init {
        // A Keystore key or wrap-secret file left by a removed wallet is useless: drop it.
        if (!vaultWritten) biometrics.delete()
        GatewayAnalytics.shared = GatewayAnalytics(prefs)
        ReliabilityDiagnostics.enabled = prefs.getBoolean(ReliabilityDiagnostics.ENABLED_KEY, false)
        applySecurity(security.value)
    }

    /** Wallet card, contacts, shared accounts, and Nostr coordination (public state only). */
    val coordination =
        org.bramble.wallet.coordination
            .CoordinationStore(core) { networkInfo }

    /** The active account's private-balance reading (docs/privacy.md); never persisted. */
    val privacy =
        org.bramble.wallet.privacy
            .PrivacyModel()

    /** [network]'s endpoints (the wallet's RPC override first), tokens and explorer. */
    val networkInfo: NetworkInfo get() = endpointNetwork(network.value, core)

    /** Whether a strong biometric is enrolled and usable on this device now. */
    val biometricsAvailable: Boolean get() = biometrics.available

    /** Where the biometric key lives (StrongBox or the TEE), for the Security screen. */
    val keyStorageLabel: String
        get() = if (biometrics.strongBox) BrambleCopy.keyStorageStrongBox else BrambleCopy.keyStorageSecureHardware

    /** Shows [error] as a toast, unless it only reports that a lock overtook the call. */
    fun showError(error: Throwable) {
        if (error !is CancellationException) showToast(describe(error))
    }

    /** Shows a fixed [message]: an error by default, or a confirmation when [positive]. */
    fun showToast(
        message: String,
        positive: Boolean = false,
    ) {
        events.trySend(StoreEvent.Toast(message, positive))
    }

    /** A confirmation toast, such as "Clipboard cleared". */
    fun showNotice(message: String) = showToast(message, positive = true)

    /** Applies a lock that overtook a running call ([CoreCalls]), once the core is locked again. */
    private fun relocked(
        exists: Boolean,
        status: SecurityStatus,
    ) {
        vaultWritten = exists
        applySecurity(status)
        // A create or import that finished after the lock has written a vault: go to unlock.
        if (route.value == Route.ONBOARDING && exists) _route.value = Route.LOCKED
        // A removal that finished after the lock has deleted it: back to first run.
        if (route.value == Route.LOCKED && !exists) {
            biometrics.delete()
            _route.value = Route.ONBOARDING
        }
    }

    // Onboarding

    // Session

    /**
     * Ends the session: wipes UI state at once on the main thread and locks the core on
     * `Dispatchers.Default`, where it may wait behind a running vault write without stalling the UI.
     * Any action still running when this is called drops its result ([SessionGuard]).
     */
    fun lock() {
        session.end()
        plans.forEach { it.cancel() }
        plans.clear()
        shieldPlans.forEach { it.cancel() }
        shieldPlans.clear()
        LedgerSigner.shared?.close()
        mutableDeployment.value = DeploymentState.UNKNOWN
        mutableSignability.value = null
        observationTicker?.cancel()
        observationTicker = null
        observedAtMs.clear()
        idleTimer?.cancel()
        idleTimer = null
        coordination.reset()
        privacy.reset()
        mutablePendingBackup.value = emptyList()
        _accounts.value = AccountsSnapshot()
        portfolio.lock()
        if (!vaultWritten) _onboardingGeneration.value += 1
        _route.value = if (vaultWritten) Route.LOCKED else Route.ONBOARDING
        calls.pendingLock =
            appScope.launch {
                val status =
                    withContext(Dispatchers.Default) {
                        core.lock()
                        core.securityStatus()
                    }
                refreshPageAccounts()
                applySecurity(status)
            }
    }

    /**
     * One account call (WalletAccounts.kt) for this session, then with [reload] a fresh read of
     * accounts and balances.
     */
    internal suspend fun <T> accountCall(
        reload: Boolean = true,
        body: (WalletCore) -> T,
    ): T {
        val ticket = session.ticket()
        val before = activeRecord?.id
        val result = calls.work(ticket) { body(core) }
        scheduleIdleLock()
        if (!reload) return result
        reloadAccounts(ticket, ensure = false)
        if (activeRecord?.id != before) {
            mutableDeployment.value = DeploymentState.UNKNOWN
            mutableSignability.value = null
            portfolio.lock()
            refreshBalances(ticket)
        }
        return result
    }

    /** Re-reads records and groups; with [ensure], first keeps, picks or projects this network's active account. */
    internal suspend fun reloadAccounts(
        ticket: Long,
        ensure: Boolean,
    ) {
        val network = network.value
        _accounts.value =
            calls.work(ticket) {
                if (ensure) core.ensureNetworkAccount(network)
                AccountsSnapshot(core.accountRecords(network), core.allAccountRecords(), core.accountGroups())
            }
        // A private reading belongs to one account record on one network; any other is dropped.
        // The read itself runs in `refreshBalances`, after deployment, never while entering.
        privacy.retain(network, _accounts.value.active?.id)
        // Every account, hide and network change re-reads here, so an open page hears of it.
        refreshPageAccounts()
    }

    /**
     * On unlock and every network switch: back to "Find your accounts" while recovery is pending
     * (never a wallet with zero accounts), else `ensureNetworkAccount` runs before anything renders.
     */
    internal suspend fun enterWallet(ticket: Long) {
        _accounts.value = AccountsSnapshot()
        mutableDeployment.value = DeploymentState.UNKNOWN
        mutableSignability.value = null
        if (calls.work(ticket) { core.recoveryPending() }) {
            _route.value = Route.DISCOVERY
            scheduleIdleLock()
            return
        }
        if (calls.work(ticket) { core.backupPending() }) {
            _route.value = Route.BACKUP
            scheduleIdleLock()
            return
        }
        try {
            reloadAccounts(ticket, ensure = true)
        } catch (error: CoreException) {
            showError(error)
        } catch (error: InternalException) {
            showError(error)
        }
        _route.value = Route.WALLET
        scheduleIdleLock()
        startActivityObservation()
        refreshBalances(ticket)
    }

    /** Shows the unlock screen at the core's idle deadline; the core enforces it regardless. */
    internal fun scheduleIdleLock() {
        idleTimer?.cancel()
        val remaining = core.sessionRemainingMs()
        if (remaining == null) {
            if (route.value.unlocked) lock()
            return
        }
        idleTimer =
            appScope.launch {
                delay(remaining.toLong())
                if (core.status() == WalletStatus.UNLOCKED) scheduleIdleLock() else lock()
            }
    }
}

/** A message from a [WalletStore] action to the UI state in [AppViewModel]. */
sealed interface StoreEvent {
    /**
     * A toast.
     *
     * @property message the text shown.
     * @property positive true for a confirmation, false for an error.
     */
    data class Toast(
        val message: String,
        val positive: Boolean,
    ) : StoreEvent

    /**
     * Unlock's biometric notice.
     *
     * @property message the security copy shown, or null to clear it.
     */
    data class BiometricNotice(
        val message: String?,
    ) : StoreEvent
}
