import SwiftUI

/// `homeView()` from `portfolio/home-view.ts`: hero total, the four major actions, and the token
/// list (`PortfolioHeroView`, `PortfolioTokens`: prices, tracked tokens, balances and their states
/// all from the core, read once through the portfolio store), the read-only flag and its recovery
/// action (`RecoveryNoticeView`, `readOnlyNotice`), and the extension's notice for a pre-fix Ready
/// key (`ReadyKeyNotice`). A read-only account greys Send and Swap, and Shield unless it is an
/// undeployed Braavos account. Home flags an undeployed account only when it is a Braavos one
/// ("Not deployed"); any other's first send deploys it, and Settings › This account opens Deploy
/// account.
struct HomeView: View {
    @Environment(WalletStore.self) private var store
    @Environment(FeatureFlagStore.self) private var flags
    let receive: () -> Void
    let open: (WalletShell.Flow) -> Void
    var send: () -> Void = { /* No action unless the shell wires the send flow. */ }
    var swap: () -> Void = { /* No action unless the shell wires the swap flow. */ }
    var privacy: () -> Void = { /* No action unless the shell wires the privacy journey. */ }
    /// The read-only flag's recovery action, dropped on any account, network or verdict change.
    @State private var recovery: RecoveryFlowModel?

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            PortfolioHeroView()
            ShieldedHeroLabel()
            RecoveryNoticeView(model: $recovery)
            if ReadyKeyNotice.shows(for: store.activeRecord) {
                Callout(
                    icon: .alert,
                    title: ReadyKeyNotice.title,
                    message: ReadyKeyNotice.body,
                    // `canMoveFunds`: no Move funds while the account is read-only.
                    action: store.readOnly ? nil : (ReadyKeyNotice.moveFunds, send)
                )
            }
            HomeActionLayout {
                ActionTile(title: "Send", icon: .send, action: send).disabled(store.account == nil || store.readOnly)
                // Hidden while the remote `swap.enabled` kill switch is on for this network.
                if flags.enabled(FeatureFlagStore.swap, on: store.network) {
                    ActionTile(title: SwapCopy.homeAction, icon: .swap, action: swap)
                        .disabled(store.account == nil || store.readOnly)
                }
                ActionTile(title: "Receive", icon: .qrCode, action: receive)
                ShieldActionTile(journey: privacy).disabled(store.shieldReadOnly)
            }
            PortfolioTokens(open: open)
            // Where the core's staking policy is on (Mainnet): the extension's Staking tab.
            if store.stakingAvailable {
                MenuGroup {
                    MenuRow(icon: .trendingUp, title: StakingCopy.title) { open(.staking) }
                }
            }
        }
        .onChange(of: store.activeSignability) { RecoveryNoticeView.drop(&recovery) }
        .onChange(of: store.activeRecord?.id) { RecoveryNoticeView.drop(&recovery) }
        .onChange(of: store.network) { RecoveryNoticeView.drop(&recovery) }
        .onDisappear { RecoveryNoticeView.drop(&recovery) }
    }
}

/// `.action-tile`: accent-soft ground, 22.5pt icon over a caption label.
struct ActionTile: View {
    /// Opacity of a tile whose action is not available.
    private static let disabledOpacity: Double = 0.4

    @Environment(\.skin) private var skin
    @Environment(\.isEnabled) private var enabled
    let title: String
    let icon: BrambleIconName
    let action: () -> Void

    var body: some View {
        let tile = BrambleMetrics.ActionTile.self
        Button(action: action) {
            VStack(spacing: tile.gap) {
                BrambleIcon(icon, size: BrambleControl.majorIcon)
                Text(title)
                    .brambleText(
                        BrambleTypeScale.body,
                        weight: BrambleMetrics.Button.weight,
                        tracking: BrambleMetrics.Button.tracking
                    )
            }
            .foregroundStyle(skin.accent)
            .padding(tile.padding)
            .frame(maxWidth: .infinity, minHeight: tile.height)
        }
        .buttonStyle(
            FillPressStyle(
                fill: skin.accentSoft,
                pressed: skin.actionTilePress,
                shape: RoundedRectangle(cornerRadius: tile.radius, style: .continuous),
                scale: BramblePress.actionTile
            )
        )
        .opacity(enabled ? 1 : Self.disabledOpacity)
        .accessibilityLabel(title)
        .accessibilityHint(enabled ? "" : "Not available on mobile yet")
    }
}
