import BrambleCore
import Observation
import SwiftUI

/// Which screen the privacy journey shows (`privacy-views.ts` `preparing` / `blocked`).
enum PrivacyJourneyScreen: Equatable {
    case preparing
    case blocked(PrivacyBlocker, hint: String?)
    /// Registration, when the build offers it (`PrivacyWrites`): proving, review, outcome.
    case activate
    /// A self-paid shield, when the build offers it.
    case shield
    /// A private send or unshield from a token screen's Unshield, when the build offers it.
    case spend
}

/// `startJourney` / `continueJourney`, decided by the core's `privacyEntry`: the host only reads
/// what an answer asks for (the deployment, or a fresh private-balance read) and asks again.
/// The core folds both "activate" and "open the shield send" into `unsupported` (docs/privacy.md
/// §11): an unregistered reading there is activation, offered when the build allows it.
@MainActor
@Observable
final class PrivacyJourney {
    private(set) var screen: PrivacyJourneyScreen = .preparing
    private(set) var activation: Strk20Activation?
    private(set) var shield: Strk20Shield?
    private(set) var spend: Strk20Spend?

    func start(_ store: WalletStore) async {
        var token = store.shieldToken
        store.shieldToken = nil
        if let spendToken = store.spendToken {
            store.spendToken = nil
            if PrivacyWrites.capabilities.canUnshield, let opened = store.makeSpend(tokenAddress: spendToken) {
                spend = opened
                screen = .spend
                return
            }
            // A spend that cannot open (a token this network does not bundle) ends on the shield's
            // blocker for the same token, never on a STRK shield.
            token = spendToken
        }
        screen = .preparing
        var deployment = store.deployment
        var afterRead = false
        guard let account = store.account else { return }
        while true {
            // The loaded STRK balance: only a loaded zero turns the deploy blocker into Fund.
            let entry = privacyEntry(
                network: store.network,
                deployment: deployment,
                strkFunded: store.strkFunding.map { $0 == .funded },
                reading: store.privacy.reading,
                afterRead: afterRead
            )
            switch entry {
            case let .blocked(blocker):
                if blocker == .unsupported, let opened = Self.shield(store, token: token) {
                    shield = opened
                    screen = .shield
                    return
                }
                if blocker == .unsupported, store.privacy.reading == .settled(registration: .unregistered),
                   PrivacyWrites.capabilities.canRegister, let started = store.makeActivation() {
                    activation = started
                    screen = .activate
                    await started.begin().value
                    return
                }
                screen = .blocked(blocker, hint: Self.hint(blocker))
                return

            // The core's own answers once its `CAPABILITIES` allow the write (wallet-core v0.15.0).
            case .shield, .activate:
                await open(entry, store: store, token: token)
                return

            case .checkDeployment:
                deployment = await store.rpc.deploymentState(of: account.address, on: store.networkInfo)
                if deployment == .unknown {
                    screen = .blocked(.service, hint: PrivacyCopy.deploymentUnchecked)
                    return
                }

            case .discovering:
                if afterRead {
                    screen = .blocked(.service, hint: PrivacyCopy.blockedServiceTitle)
                    return
                }
                await store.refreshPrivacy()
                afterRead = true
            }
        }
    }

    /// Opens the screen the core named; Unsupported stands when it cannot be opened (locked).
    private func open(_ entry: PrivacyEntry, store: WalletStore, token: String?) async {
        if entry == .shield, let opened = store.makeShield(tokenAddress: token) {
            shield = opened
            screen = .shield
        } else if entry == .activate, let started = store.makeActivation() {
            activation = started
            screen = .activate
            await started.begin().value
        } else {
            screen = .blocked(.unsupported, hint: nil)
        }
    }

    /// Where Unsupported means "open the shield": a token screen's Shield (whose first shield
    /// also activates), or a registered account. Only when the build offers shielding.
    private static func shield(_ store: WalletStore, token: String?) -> Strk20Shield? {
        guard PrivacyWrites.capabilities.canShield,
              token != nil || store.privacy.reading == .settled(registration: .registered) else { return nil }
        return store.makeShield(tokenAddress: token)
    }

    /// The reason line under a blocker. Service text is never shown, so a failed read carries the
    /// extension's fallback, "Private balances unavailable".
    static func hint(_ blocker: PrivacyBlocker) -> String? {
        switch blocker {
        case .deploy:
            PrivacyCopy.deployRequired

        case .fund:
            PrivacyCopy.fundsRequired

        case .service:
            PrivacyCopy.blockedServiceTitle

        default:
            nil
        }
    }
}

/// The privacy flow screen: the preparing wait, or one blocker with its next step.
struct PrivacyJourneyView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.dismiss) private var dismiss
    @State private var journey = PrivacyJourney()
    /// Bumped by Try again: `.task(id:)` restarts the journey and cancels it when the screen leaves.
    @State private var attempt = 0
    let chooseNetwork: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: BrambleMetrics.Screen.gap) {
                FlowHeader(
                    title: PrivacyCopy.headerJourney,
                    subtitle: journey.spend?.token.symbol ?? "STRK",
                    network: store.networkLabel
                ) { dismiss() }
                switch journey.screen {
                case .preparing:
                    preparing

                case let .blocked(blocker, hint):
                    blocked(blocker, hint: hint)

                case .shield:
                    if let shield = journey.shield {
                        Strk20ShieldView(model: shield, leave: { dismiss() }, viewActivity: viewActivity)
                    }

                case .spend:
                    if let spend = journey.spend {
                        Strk20SpendView(model: spend, leave: { dismiss() }, viewActivity: viewActivity)
                    }

                case .activate:
                    if let activation = journey.activation {
                        ActivationView(model: activation, leave: { dismiss() }, viewActivity: viewActivity)
                    }
                }
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        // A confirmed spend settles on its own; the sheet stays put while it does.
        .interactiveDismissDisabled(journey.spend?.stage == .working)
        .task(id: attempt) { await journey.start(store) }
        .onDisappear {
            journey.activation?.close()
            journey.shield?.close()
            journey.spend?.close()
        }
    }

    private func viewActivity() {
        store.tab = .activity
        dismiss()
    }

    private var preparing: some View {
        VStack(spacing: BrambleSpace.lg) {
            ProgressView().controlSize(.large)
            PrivacyHeading(title: PrivacyCopy.preparingTitle)
            PrivacyTaskList(tasks: [
                (PrivacyCopy.preparingTask1, .active),
                (PrivacyCopy.preparingTask2, .pending),
                (PrivacyCopy.preparingTask3, .pending),
                (PrivacyCopy.preparingTask4, .pending)
            ])
            Text(PrivacyCopy.preparingHint).brambleText(BrambleTypeScale.label).foregroundStyle(skin.muted)
            PillButton(PrivacyCopy.backToWallet, kind: .secondary) { dismiss() }
        }
        .accessibilityElement(children: .contain)
    }

    private func blocked(_ blocker: PrivacyBlocker, hint: String?) -> some View {
        let copy = blocker.copy
        return VStack(spacing: BrambleSpace.lg) {
            Medallion(icon: .shield)
            PrivacyHeading(title: copy.title, text: copy.body)
            if let hint {
                Text(hint)
                    .brambleText(BrambleTypeScale.label)
                    .foregroundStyle(skin.muted)
                    .multilineTextAlignment(.center)
            }
            switch blocker {
            case .network:
                PillButton(copy.action, icon: .globe) { chooseNetwork() }

            case .service:
                PillButton(copy.action, icon: .refresh) { attempt += 1 }

            default:
                // Deploy, fund, pending and unsupported offer no action on mobile (§2.5).
                EmptyView()
            }
            PillButton(PrivacyCopy.backToWallet, kind: .secondary) { dismiss() }
        }
    }
}

/// Token detail's privacy section (`tokenDetailFlow` summary + `privacyActions`, §2.3), shown on
/// the portfolio's token-detail screen (`TokenDetailView`). An undeployed account gets one
/// "Shield" control, funded or not: the journey it opens names the deploy or fund blocker.
struct TokenPrivacySection: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    let tokenAddress: String
    let journey: () -> Void

    private static let lockIconSize: CGFloat = 12

    var body: some View {
        let detail = store.tokenDetailPrivacyFor(tokenAddress)
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            summary(detail.summary)
            switch detail.action {
            case .none:
                EmptyView()

            case .shield, .goPrivate:
                // One control, opening the journey (which names a deploy or fund blocker itself).
                ForEach(detail.action.labels, id: \.self) { label in
                    PillButton(label, icon: .shield, action: journey)
                }

            case .shieldFirst:
                // The first shield (which registers too) is a send; not built on mobile either.
                PillButton(PrivacyCopy.detailShieldFirst, icon: .shield, action: shieldThis)
                    .disabled(!PrivacyWrites.capabilities.canShield)
                if !PrivacyWrites.capabilities.canShield { unsupported }

            case .shieldUnshield:
                let labels = detail.action.labels
                HStack(spacing: BrambleSpace.sm) {
                    PillButton(labels.first ?? PrivacyCopy.detailShield, icon: .shield, action: shieldThis)
                    .disabled(!PrivacyWrites.capabilities.canShield)
                    PillButton(labels.last ?? PrivacyCopy.detailUnshield, kind: .secondary, action: unshieldThis)
                        .disabled(!PrivacyWrites.capabilities.canUnshield)
                }
                if !PrivacyWrites.capabilities.canUnshield { unsupported }
            }
        }
    }

    /// "Not available in the mobile app yet", under an action the build does not offer.
    private var unsupported: some View {
        Text(PrivacyCopy.unsupportedTitle).brambleText(BrambleTypeScale.label).foregroundStyle(skin.muted)
    }

    /// Opens the journey on a private spend of this token (Unshield, switchable to a private send).
    private func unshieldThis() {
        store.spendToken = tokenAddress
        journey()
    }

    /// Opens the journey on this token's shield.
    private func shieldThis() {
        store.shieldToken = tokenAddress
        journey()
    }

    @ViewBuilder
    private func summary(_ summary: DetailSummary) -> some View {
        switch summary {
        case .none:
            EmptyView()

        case .retry:
            Button {
                Task { await store.refreshPrivacy() }
            } label: {
                line(PrivacyCopy.retry, muted: true)
            }
            .buttonStyle(.plain)

        case .registerToStart:
            line(PrivacyCopy.registerToStart, muted: true)

        case .notOnThisNetwork:
            line(PrivacyCopy.blockedNetworkTitle, muted: true)

        case .otherWallet:
            line("\(PrivacyCopy.otherWallet) \(PrivacyCopy.otherWalletNext)", muted: true)

        case let .amount(text):
            line(text, muted: false)
        }
    }

    private func line(_ value: String, muted: Bool) -> some View {
        HStack {
            HStack(spacing: BrambleSpace.xs) {
                BrambleIcon(.lock, size: Self.lockIconSize)
                Text(PrivacyCopy.privateBalance)
            }
            .foregroundStyle(skin.muted)
            Spacer()
            Text(value).fontWeight(muted ? .regular : .bold).foregroundStyle(muted ? skin.muted : skin.text)
        }
        .brambleText(BrambleTypeScale.body)
        .accessibilityElement(children: .combine)
    }
}
