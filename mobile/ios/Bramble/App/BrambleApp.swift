import BrambleCore
import SwiftUI

@main
struct BrambleApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase
    @State private var store: WalletStore
    @State private var flags: FeatureFlagStore

    init() {
        #if DEBUG
        // A refused override stops the launch: silently using the default service would send the
        // viewing key somewhere the developer did not choose.
        do { try PrivacyEndpointOverride.apply() } catch {
            preconditionFailure("\(PrivacyEndpointOverride.argument) refused by the core: \(error)")
        }
        #endif
        let directory: URL
        do { directory = try VaultDirectory.prepare() } catch {
            preconditionFailure("vault directory could not be prepared: \(error)")
        }
        UITestHooks.prepare(vaultDirectory: directory)
        let core: WalletCore
        do { core = try WalletCore(dataDir: directory.path, clock: DeviceClock()) } catch {
            preconditionFailure("wallet core could not be opened: \(error)")
        }
        do { try PrivacyWrites.install(core) } catch {
            preconditionFailure("\(PrivacyWrites.argument) refused by the core: \(error)")
        }
        let walletStore = WalletStore(core: core)
        _store = State(initialValue: walletStore)
        _flags = State(
            initialValue: FeatureFlagStore(
                flags: FeatureFlags(dataDir: directory.path),
                transport: walletStore.portfolio.transport,
                clock: walletStore.portfolio.clock
            )
        )
    }

    var body: some Scene {
        WindowGroup {
            SkinProvider {
                RootView()
                    .environment(store)
                    .environment(flags)
                    // Covers the app-switcher snapshot so a phrase or balance never lands in it.
                    .overlay { if phase != .active { PrivacyCover() } }
            }
            .onChange(of: phase) { _, next in
                // Sheets present above the overlay, so the cover also goes up in its own window.
                delegate.privacyWindow.update(covered: next != .active)
                // Leaving the foreground ends the session: the core zeroizes the phrase.
                if next == .background { store.lock() }
                // Coming back: biometric enrolment and the idle deadline are re-checked.
                if next == .active { store.sceneBecameActive() }
            }
            // Remote flags refresh on entering the foreground and every 30 minutes there; leaving
            // for the background cancels the loop.
            .task(id: phase == .background) {
                if phase != .background { await flags.whileForeground() }
            }
        }
    }
}

/// App-lifetime hooks: blocks third-party keyboards app-wide, so no keyboard extension sees a
/// passphrase or a phrase word, and none can learn from them; and owns the app-switcher cover
/// window, which must outlive any one view.
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    /// The cover the scene raises whenever it leaves `.active`.
    let privacyWindow = PrivacyWindow()

    func application(
        _: UIApplication,
        shouldAllowExtensionPointIdentifier identifier: UIApplication.ExtensionPointIdentifier
    ) -> Bool {
        identifier != .keyboard
    }
}

/// App-private vault location: Application Support, complete file protection, no backups.
enum VaultDirectory {
    static func prepare() throws -> URL {
        var url = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        .appendingPathComponent("vault", isDirectory: true)
        try FileManager.default.createDirectory(
            at: url,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
        )
        // createDirectory leaves an existing directory's class alone: re-assert it every launch, so
        // the files the core writes there (vault.json, its .tmp, security.json) inherit it. The
        // app-wide default comes from the Data Protection entitlement (Bramble.entitlements).
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return url
    }
}

struct RootView: View {
    @Environment(WalletStore.self) private var store

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        DeviceClassReader {
            ZStack(alignment: .bottom) {
                switch store.route {
                case .onboarding:
                    OnboardingFlow()

                case .locked:
                    UnlockView()

                case .discovery:
                    OnboardingFlow(resumingDiscovery: true)

                case .backup:
                    OnboardingFlow(resumingBackup: store.pendingBackup.isEmpty ? .revealBackup : .savePhrase)

                case .wallet:
                    WalletShell()
                }
            }
            // A route change tears down the screen whose field held the keyboard (Remove wallet's
            // passphrase, a lock mid-typing). Without this the keyboard outlives its field, unseen,
            // and swallows taps on the next screen's foot actions.
            .onChange(of: store.route) {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
                )
            }
            // Errors, plus the few confirmations raised through `store.notify`; other success is
            // shown in place by each screen. Stacked above the screen's foot action when it marks
            // one, else at the dock offset.
            .overlayPreferenceValue(ToastAnchorKey.self) { anchor in
                GeometryReader { proxy in
                    ToastHost(
                        message: store.toast,
                        tone: store.toastTone,
                        bottom: ToastHost.offset(above: anchor, in: proxy)
                    ) { store.toast = nil }
                }
            }
        }
        .animation(
            BrambleMotionPolicy.animation(
                BrambleEase.out.animation(ms: BrambleMotion.enterMs),
                reduceMotion: reduceMotion
            ),
            value: store.route
        )
        .brambleHaptic(.success, trigger: store.route) { old, new in old != .wallet && new == .wallet }
    }
}

/// Covers the app-switcher snapshot so no phrase, address, or balance lands in it.
struct PrivacyCover: View {
    /// Width of the wordmark centred on the cover.
    private static let wordmarkWidth: CGFloat = 180

    @Environment(\.skin) private var skin

    var body: some View {
        ZStack {
            skin.bg.ignoresSafeArea()
            Image(.brandWordmark)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: Self.wordmarkWidth)
                .foregroundStyle(skin.text)
                .accessibilityLabel("Bramble")
        }
    }
}
