import BrambleCore
import SwiftUI

/// The lock glyph beside private-balance labels, smaller than the standard icon.
private let privacyLockIconSize: CGFloat = 12

/// The Home Shield tile (`wallet-shell.ts` `shieldTile`). Label and accessibility label are the
/// extension's: it always reads "Shield", and the accessible name carries the reason. Every
/// enabled tile opens the privacy journey, which names a deploy or fund blocker itself; the
/// extension's "Send in Shield mode" is the journey's Unsupported blocker on mobile (§2.1).
struct ShieldActionTile: View {
    @Environment(WalletStore.self) private var store
    let journey: () -> Void

    var body: some View {
        let tile = store.shieldTileState
        // A read-only account greys it and says so (`shell.tile.shieldReadOnly`).
        let readOnly = store.shieldReadOnly
        ActionTile(title: tile.copy.label, icon: .shield, action: journey)
            .disabled(tile == .noStrkToken || store.account == nil || readOnly)
            .accessibilityLabel(readOnly ? RecoveryCopy.shieldReadOnly : tile.copy.accessibility)
    }
}

/// `.hero-stale`: "Includes shielded balances" under the total.
struct ShieldedHeroLabel: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin

    var body: some View {
        if store.includesShieldedBalances {
            HStack(spacing: BrambleMetrics.Hero.gap) {
                BrambleIcon(.lock, size: privacyLockIconSize)
                Text(PrivacyCopy.heroShielded).brambleText(BrambleTypeScale.caption)
            }
            .foregroundStyle(skin.muted)
            .frame(maxWidth: .infinity)
        }
    }
}

/// `data-privacy-retry`: "Private balances · Try again" under the list after a failed read, or
/// "Not available on this network" in its place, without a retry, where no pool is configured.
struct PrivacyRetryRow: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin

    var body: some View {
        switch store.privacyHomeRow {
        case .none:
            EmptyView()

        case .retry:
            Button { Task { await store.refreshPrivacy() } } label: {
                row(PrivacyCopy.retry).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(PrivacyCopy.privateBalances), \(PrivacyCopy.retry)")

        case .notOnThisNetwork:
            row(PrivacyCopy.blockedNetworkTitle)
                .accessibilityElement(children: .combine)
        }
    }

    private func row(_ value: String) -> some View {
        HStack {
            HStack(spacing: BrambleSpace.xs) {
                BrambleIcon(.lock, size: privacyLockIconSize)
                Text(PrivacyCopy.privateBalances)
            }
            Spacer()
            Text(value)
        }
        .brambleText(BrambleTypeScale.label)
        .foregroundStyle(skin.muted)
        .padding(BrambleMetrics.TokenRow.padding)
        .frame(minHeight: BrambleControl.hit)
    }
}

/// Receive's `privacyPoolNotice`: only on a settled unregistered reading, as design-mobile's
/// `Callout`. The register variant opens the journey (which ends at the Unsupported blocker);
/// deploy-first shows its text with the deploy action suppressed; fund-first is static.
struct PoolNoticeView: View {
    @Environment(WalletStore.self) private var store

    var body: some View {
        if let copy = store.poolNotice.copy {
            if let action = copy.action {
                NavigationLink(value: WalletShell.Flow.privacy) {
                    Callout(icon: .shield, title: PrivacyCopy.noticeTitle, message: "\(copy.body) \(action)")
                }
                .buttonStyle(.plain)
            } else {
                Callout(icon: .shield, title: PrivacyCopy.noticeTitle, message: copy.body)
            }
        }
    }
}
