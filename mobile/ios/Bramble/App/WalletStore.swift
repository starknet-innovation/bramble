import BrambleCore
import Foundation
import Observation

/// Fixed parameters of the store's core calls.
private enum WalletDefaults {
    /// Words in a newly created recovery phrase.
    static let newPhraseWordCount: UInt8 = 12
}

/// UI state over the Rust `WalletCore`. Everything secret stays inside the core: this type holds
/// public account metadata, and a new recovery phrase only while onboarding shows and verifies it
/// (`pendingBackup`), cleared when onboarding finishes or the app locks.
@MainActor
@Observable
final class WalletStore {
    /// `discovery`: an imported vault still waiting for "Find your accounts" (recovery pending).
    /// `backup`: a created wallet whose Confirm backup step is still owed (the core's
    /// `backupPending`), resumed at Save phrase after every unlock until it is confirmed.
    enum Route: Equatable { case onboarding, locked, discovery, backup, wallet }
    enum Tab: Equatable { case home, activity, settings }

    private(set) var route: Route = .onboarding
    var tab: Tab = .home
    /// Every account on the selected network, as the core renders it (name, label, type, group).
    var records: [AccountRecord] = []
    /// Every account on every network, for the groups editor.
    var allRecords: [AccountRecord] = []
    var groups: [AccountGroup] = []
    /// The active account: one for the whole vault, as in the extension. Everything that acts for
    /// an account (send, deploy, activity) names it by `activeRecord.id`, never by index.
    var activeRecord: AccountRecord?
    private(set) var busy = false
    /// Cancels a Ledger import when its activity reads outlive this session.
    @ObservationIgnored private(set) var lockGeneration = 0
    /// Words of a just-created wallet, or of one whose backup is still pending (revealed through
    /// the core's password-checked path); never persisted, cleared on finish or lock.
    private(set) var pendingBackup: [String] = []
    /// A transient message shown as a toast: an error unless it was raised through `notify`.
    var toast: String?
    /// The message `notify` raised last. Only while it is still the toast does the toast take the
    /// success tone, so an error assigned over a notice is always shown as an error.
    @ObservationIgnored private var notice: String?
    /// The message `warn` raised last; while it is still the toast, the toast is neutral.
    @ObservationIgnored private var caution: String?
    var toastTone: ToastTone {
        guard let toast else { return .error }
        if toast == notice { return .success }
        return toast == caution ? .neutral : .error
    }
    /// Lock, backoff and biometric state from the core (passive; never renews the session).
    private(set) var security: SecurityStatus
    /// When the next passphrase attempt is allowed, on the monotonic clock; nil when it is now.
    private(set) var retryAt: ContinuousClock.Instant?
    /// Set when biometrics were invalidated, so the unlock screen can explain why.
    var biometricNotice: String?
    /// Fires the idle lock in the UI at the core's deadline (the core enforces it regardless).
    @ObservationIgnored private var idleTimer: Task<Void, Never>?
    /// The core's judgement of the selected account's deployment, for the privacy gates.
    var deployment: DeploymentState = .unknown
    /// Home's read-only verdict and the account it was read for (WalletStore+Recovery.swift).
    var signability: (accountId: String, verdict: Signability)?
    /// Home's recovery action, held here so a submission outlives Home (`RecoveryNoticeView`).
    var recovery: RecoveryFlowModel?
    /// Open transfer plans, closed on lock (defence in depth: the core refuses them anyway).
    var nftGallery: AccountNftGallery?
    var plans: [TransferPlan] = []
    /// Open STRK20 shield plans, closed on lock like `plans`.
    var shieldPlans: [Strk20ShieldPlan] = []
    /// The token a token screen's Shield hands to the privacy journey; nil shields STRK.
    var shieldToken: String?
    /// The token a token screen's Unshield hands to the privacy journey (a private spend).
    var spendToken: String?
    /// When each observed record was last read (ms), so reconciliation keeps the extension's cadence.
    var observedAtMs: [String: UInt64] = [:]
    /// Ticks `observeActivity` while the wallet is open (WalletStore+Send.swift); cancelled on lock.
    @ObservationIgnored var observationTicker: Task<Void, Never>?
    /// The selected account's private-balance reading (WalletStore+Privacy.swift); never persisted.
    let privacy = PrivacyModel()

    var network: NetworkId {
        didSet { UserDefaults.standard.set(network == .sepolia ? "sepolia" : "mainnet", forKey: "network") }
    }

    let core: WalletCore
    let rpc: RpcClient
    @ObservationIgnored private var browserRequests: DappRequestSink?

    /// Wallet card, contacts, shared accounts, and Nostr coordination (public state only).
    @ObservationIgnored private(set) lazy var coordination = CoordinationStore(wallet: self)
    /// Prices, tracked tokens, balances, and the account's one activity list (the core's log),
    /// for Home, Activity and Send (mobile/docs/portfolio-activity.md).
    let portfolio: PortfolioStore

    init(core: WalletCore, rpc: RpcClient = RpcClient()) {
        self.core = core
        self.rpc = rpc
        portfolio = PortfolioStore(activity: core.activityBook()) { [core] network, preferences in
            core.explorerFallbackAllowed(network: network, preferences: preferences)
        }
        network = UserDefaults.standard.string(forKey: "network") == "sepolia" ? .sepolia : .mainnet
        security = core.securityStatus()
        route = core.status() == .noWallet ? .onboarding : .locked
        if route == .onboarding { BiometricKeychain.delete() }
        refreshSecurity()
    }

    /// Shows a confirmation (not an error) as the toast, in the success tone.
    func notify(_ message: String) {
        notice = message
        toast = message
    }

    /// Shows a caution that is neither an error nor a confirmation (the screenshot warning) in the
    /// neutral tone: the extension's toast has no warning tone, so this is its untoned `.toast`.
    func warn(_ message: String) {
        caution = message
        toast = message
    }

    /// Runs PBKDF2-bound core work off the main actor.
    func work<T: Sendable>(_ body: @escaping @Sendable () throws -> T) async throws -> T {
        busy = true
        defer { busy = false }
        return try await Task.detached(priority: .userInitiated, operation: body).value
    }

    // MARK: Onboarding

    func create(password: String) async throws {
        let walletCore = core, selected = network
        do {
            pendingBackup = try await work {
                try walletCore.createWalletOnNetwork(
                    password: password,
                    wordCount: WalletDefaults.newPhraseWordCount,
                    network: selected
                )
            }.words
        } catch {
            routeToUnlockIfLockedDuringCreation(error)
            throw error
        }
    }

    func importWallet(phrase: String, password: String) async throws {
        let walletCore = core
        do {
            try await work { try walletCore.importWallet(password: password, phrase: phrase) }
        } catch {
            routeToUnlockIfLockedDuringCreation(error)
            throw error
        }
    }

    /// A lock (the app went to the background) that overtook a create or import has left a vault
    /// on disk without a session, so retrying would only answer "A wallet already exists". Go to
    /// Unlock instead, as Android's `relocked` does: unlocking resumes at Save phrase (the backup
    /// is still pending) or at account discovery (the import's recovery is still pending).
    func routeToUnlockIfLockedDuringCreation(_ error: Error) {
        if case CoreError.Locked = error, core.status() == .locked {
            route = .locked
        }
    }

    /// The first account of a just-created vault, for the review step.
    func previewAccount() async throws -> AccountRecord? {
        let walletCore = core
        return try await work { try walletCore.activeAccount() }
    }

    /// Records that Confirm backup succeeded, so no later unlock returns to Save phrase. Throws
    /// the core's error; the flag then stays set and the step is offered again.
    func confirmBackup() async throws {
        let walletCore = core
        try await work { try walletCore.confirmBackup() }
    }

    /// Reveals the words of a wallet whose backup is still pending, for Save phrase, after the
    /// passphrase check the core applies to every reveal (throttled and counted).
    func revealPendingBackup(password: String) async throws {
        pendingBackup = try await revealPhrase(password: password)
    }

    /// Leaves onboarding for the wallet; the backup words are dropped here.
    func finishOnboarding() async {
        pendingBackup = []
        await enterWallet()
    }

    // MARK: Session

    func unlock(password: String) async throws {
        let walletCore = core
        do {
            try await work { try walletCore.unlock(password: password) }
        } catch {
            refreshSecurity()
            throw error
        }
        biometricNotice = nil
        refreshSecurity()
        // A backup still owed resumes at Save phrase with the words revealed by this same,
        // just-checked passphrase; if that reveal fails, the backup step asks for it again.
        if (try? walletCore.backupPending()) == true {
            pendingBackup = (try? await revealPhrase(password: password)) ?? []
        }
        await enterWallet()
    }

    func lock() {
        lockGeneration += 1
        nftGallery = nil
        idleTimer?.cancel()
        observationTicker?.cancel()
        observationTicker = nil
        privacy.reset()
        plans.forEach { $0.cancel() }
        plans = []
        shieldPlans.forEach { $0.cancel() }
        shieldPlans = []
        LedgerSigner.shared.close()
        observedAtMs = [:]
        deployment = .unknown
        signability = nil
        recovery = nil
        core.lock()
        refreshPageAccounts()
        refreshSecurity()
        coordination.reset()
        portfolio.lock()
        pendingBackup = []
        records = []
        allRecords = []
        groups = []
        activeRecord = nil
        tab = .home
        if core.status() != .noWallet { route = .locked }
    }

    func deleteWallet(password: String) async throws {
        let walletCore = core
        do {
            try await work { try walletCore.deleteWallet(password: password) }
        } catch {
            refreshSecurity()
            throw error
        }
        BiometricKeychain.delete()
        GatewayAnalytics.shared.reset()
        lock()
        portfolio.deleteFiles()
        route = .onboarding
    }

    /// Routes into the wallet: back to discovery while recovery is pending; otherwise the network
    /// switch rule (keep, pick, or project the active account) runs before anything renders.
    func enterWallet() async {
        if (try? core.recoveryPending()) == true {
            route = .discovery
            scheduleIdleLock()
            return
        }
        if (try? core.backupPending()) == true {
            route = .backup
            scheduleIdleLock()
            return
        }
        await reloadAccounts(ensure: true)
        route = .wallet
        scheduleIdleLock()
        startActivityObservation()
        await refreshBalances(reset: true)
    }

    // MARK: Security

    /// Re-reads the core's security state. Passive: never renews the idle window.
    func refreshSecurity() {
        security = core.securityStatus()
        retryAt = security.retryAfterMs > 0 ? .now + .milliseconds(Int64(security.retryAfterMs)) : nil
    }

    /// Shows the unlock screen at the core's idle deadline. The core refuses every operation past
    /// it anyway; this only keeps the screen honest.
    func scheduleIdleLock() {
        idleTimer?.cancel()
        guard let remaining = core.sessionRemainingMs() else {
            if route == .wallet || route == .discovery || route == .backup { lock() }
            return
        }
        idleTimer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int64(remaining)))
            guard !Task.isCancelled, let self else { return }
            if core.status() == .unlocked { scheduleIdleLock() } else { lock() }
        }
    }

    /// Each time the app becomes active: clean up after a removed wallet, reconcile biometric
    /// enrolment (a real change locks and drops the slot), and apply the idle lock.
    func sceneBecameActive() {
        if core.status() == .noWallet {
            BiometricKeychain.delete()
            return
        }
        do {
            try core.reconcileBiometricDomain(domain: BiometricKeychain.domain())
        } catch CoreError.BiometricInvalidated {
            invalidateBiometric()
        } catch {
            // Any other failure leaves the biometric slot as it is; the core still guards unlock.
        }
        if route == .wallet || route == .discovery || route == .backup, core.status() != .unlocked { lock() }
        refreshSecurity()
    }

    private func invalidateBiometric() {
        BiometricKeychain.delete()
        biometricNotice = BrambleCopy.biometricInvalidated
            .replacingOccurrences(of: "{biometry}", with: BiometricKeychain.name)
        lock()
    }

    /// Prompts for biometrics and unlocks with the released wrap secret. A non-match, cancel or
    /// lockout returns quietly so the passphrase stays available, and keeps the slot.
    func unlockWithBiometric() async {
        guard security.biometricEnabled else { return }
        let reason = BrambleCopy.biometricPromptReason
        let read = await Task.detached(priority: .userInitiated) { await BiometricKeychain.read(reason: reason) }.value
        switch read {
        case .fallback:
            return

        case .invalidated:
            try? core.biometricInvalidated()
            invalidateBiometric()

        case .secret(let secret):
            // Wiped as soon as the core has its copy, before any suspension point.
            let unlocked = Result { try core.unlockWithBiometric(wrapSecret: secret.data) }
            secret.wipe()
            do {
                try unlocked.get()
                biometricNotice = nil
                refreshSecurity()
                await enterWallet()
            } catch CoreError.BiometricInvalidated {
                invalidateBiometric()
            } catch {
                toast = describe(error)
            }
        }
    }

    /// Re-checks the passphrase, stores a fresh wrap secret behind biometrics, and adds the slot.
    /// Does nothing while biometric unlock is already on: storing a new secret replaces the
    /// Keychain item before the core checks the passphrase, so a mistyped one would leave the
    /// existing slot without the secret that opens it.
    func enableBiometric(password: String) async throws {
        refreshSecurity()
        guard !security.biometricEnabled else { return }
        guard let domain = BiometricKeychain.enrolmentState() else { throw BiometricKeychain.Failure.unavailable }
        guard await BiometricKeychain.confirm(reason: BrambleCopy.biometricPromptReason) else {
            throw BiometricKeychain.Failure.cancelled
        }
        // One owner for W, wiped in place once the Keychain and the core have copied it.
        let secret = WrapSecret(try BiometricKeychain.newWrapSecret())
        defer { secret.wipe() }
        try BiometricKeychain.store(secret.data)
        let walletCore = core
        do {
            try await work {
                try walletCore.enableBiometricUnlock(password: password, wrapSecret: secret.data, domainState: domain)
            }
        } catch {
            BiometricKeychain.delete()
            refreshSecurity()
            throw error
        }
        refreshSecurity()
        scheduleIdleLock()
    }

    func disableBiometric() {
        try? core.disableBiometricUnlock()
        BiometricKeychain.delete()
        refreshSecurity()
    }

    /// Reads the active account's balances through the portfolio (the one balance read: tracked
    /// tokens, saved snapshots, prices). `reset` enters the account's scope, serving its saved
    /// figures first; otherwise the read is forced, as pull-to-refresh and Retry ask.
    func refreshBalances(reset: Bool = false) async {
        // A private reading belongs to one account record on one network; anything else is dropped.
        privacy.retain(network: network, accountId: activeRecord?.id)
        guard let active = activeRecord else { return }
        if reset || portfolio.scope?.accountId != active.id {
            await portfolio.load(account: active, network: networkInfo)
        } else {
            await portfolio.refresh(force: true)
        }
        await refreshSendState()
        await refreshPrivacy()
    }

    /// Base units per symbol of the network's own tokens, from the portfolio's loaded balances
    /// (Send's amount checks and the deploy notice). Empty until they have loaded.
    var balances: [String: String] {
        guard case let .loaded(view) = portfolio.balances else { return [:] }
        var bySymbol: [String: String] = [:]
        for token in networkInfo.tokens {
            let id = tokenConfigId(network: network, symbol: token.symbol, address: token.address)
            if let row = view.balances.first(where: { $0.token.id == id }) { bySymbol[token.symbol] = row.balance }
        }
        return bySymbol
    }

    /// Whether the last balance read answered (or saved figures are showing).
    var networkHealthy: Bool {
        if case .failed = portfolio.balances { return false }
        return true
    }

    /// The active account's one activity list: this wallet's transactions and on-chain history,
    /// as the core's log holds them (the same rows the Activity screen groups).
    var activity: [ActivityEntry] { portfolio.activityView?.entries ?? [] }
}

/// User-facing text for a core error, in the extension's wording. Never includes input. The one
/// pass-through text (a core refusal) goes through `redactEndpoints`, as every failure text does
/// before it is shown, logged or reported: an RPC override URL may carry an API key.
func describe(_ error: Error) -> String {
    switch error as? CoreError {
    case .WrongPassword:
        BrambleCopy.incorrectPassphrase

    case .Throttled(let retryAfterMs):
        throttledText(ms: retryAfterMs)

    case .BiometricInvalidated:
        BrambleCopy.biometricInvalidated.replacingOccurrences(of: "{biometry}", with: BiometricKeychain.name)

    case .InvalidInput(let reason) where reason == "braavos ledger account not found":
        FriendlyError.message(reason)

    case .Rpc(let reason) where reason == "braavos ledger account status unavailable":
        FriendlyError.message(reason)

    case .InvalidInput(let reason):
        redactEndpoints(text: reason.prefix(1).uppercased() + reason.dropFirst())

    case .WalletExists:
        "A wallet already exists on this device"

    case .Locked:
        "The wallet is locked"

    default:
        "Something went wrong. Try again."
    }
}

/// Unit sizes for the throttle countdown.
private enum ThrottleClock {
    static let millisecondsPerSecond: UInt64 = 1_000
    static let secondsPerMinute = 60
    static let secondsPerHour = 3_600
}

/// "Too many attempts. Try again in 1:59." for a remaining delay.
func throttledText(ms milliseconds: UInt64) -> String {
    // Rounds up, so a partial second still shows as one.
    let perSecond = ThrottleClock.millisecondsPerSecond
    let seconds = Int((milliseconds + perSecond - 1) / perSecond)
    let minute = ThrottleClock.secondsPerMinute, hour = ThrottleClock.secondsPerHour
    let clockSeconds = String(format: "%02d", seconds % minute)
    let time = seconds >= hour
        ? "\(seconds / hour):\(String(format: "%02d", seconds % hour / minute)):\(clockSeconds)"
        : "\(seconds / minute):\(clockSeconds)"
    return BrambleCopy.throttled.replacingOccurrences(of: "{time}", with: time)
}

extension WalletStore {
    /// One browser session for the current wallet and its portfolio preferences.
    var dappRequests: DappRequestSink {
        if let browserRequests, browserRequests.tokens === portfolio.preferences { return browserRequests }
        let fresh = DappRequestSink(core: core, tokens: portfolio.preferences)
        browserRequests = fresh
        return fresh
    }

    /// Sends an open page `accountsChanged` when what it sees changed; nothing when no browser ran.
    func refreshPageAccounts() {
        browserRequests?.page.refresh(shown: network)
    }

    func revealPhrase(password: String) async throws -> [String] {
        let walletCore = core
        defer { refreshSecurity(); scheduleIdleLock() }
        return try await work { try walletCore.revealRecoveryPhrase(password: password).words }
    }
}
