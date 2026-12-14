import BrambleCore
import SwiftUI

/// Settings › Shadow accounts (the extension's `shadow-accounts-ui.ts`): the active account's
/// recorded STRK20 shadow scopes, read from the encrypted vault (`strk20ShadowScopes`) with no
/// network read. The origins say which sites the person used privately, so nothing here logs,
/// persists or reports them.
@MainActor
enum ShadowAccounts {
    /// What a read gave: the records, or a failure (no account while locked, or the core refused,
    /// as for an account with no private route). A failure is never shown as no records.
    enum Records: Equatable {
        case failed
        case listed([Strk20ShadowScope])
    }

    /// The account's recorded scopes for its network's current pool.
    static func read(_ core: WalletCore, accountId: String?) -> Records {
        guard let accountId, let scopes = try? core.strk20ShadowScopes(accountId: accountId) else { return .failed }
        return .listed(scopes)
    }

    /// Settings shows the row once the account has a record, or while any STRK20 write is on (the
    /// gate "Unlock private transactions" uses): only a write can record a scope.
    static func shown(_ records: Records, anyWrite: Bool) -> Bool {
        guard case let .listed(scopes) = records else { return anyWrite }
        return anyWrite || !scopes.isEmpty
    }

    /// The recorded nonces as the extension labels a shadow account: `#1, #2`, in base 10.
    static func nonces(_ scope: Strk20ShadowScope) -> String {
        scope.nonces.map { "#" + (Strk20Activation.decimal(hex: $0) ?? $0) }.joined(separator: ", ")
    }

    /// Under the row of a scope recorded under another anonymizer (`current == false`).
    static func otherAnonymizer(_ scope: Strk20ShadowScope) -> String {
        DappCopy.shadowAccountsOtherAnonymizer.replacingOccurrences(of: "{address}", with: scope.anonymizer)
    }
}

extension WalletStore {
    /// The active account's recorded scopes (`ShadowAccounts.read`).
    func shadowScopes() -> ShadowAccounts.Records {
        ShadowAccounts.read(core, accountId: activeRecord?.id)
    }

    /// Whether Settings lists Shadow accounts (`ShadowAccounts.shown`).
    var shadowAccountsShown: Bool {
        ShadowAccounts.shown(shadowScopes(), anyWrite: PrivacyWrites.anyWrite)
    }
}

/// `shadowAccountsFlow`: one row per recorded scope with its site, label and nonces. A scope
/// recorded under another anonymizer is listed in muted text with the reason it cannot be reached.
struct ShadowAccountsView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.dismiss) private var dismiss
    /// nil until read.
    @State private var records: ShadowAccounts.Records?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
                FlowHeader(title: DappCopy.shadowAccountsTitle, network: store.networkLabel) { dismiss() }
                switch records {
                case nil:
                    EmptyView()

                case .failed:
                    EmptyState(message: FriendlyError.message("shadow_accounts_unavailable"))

                case let .listed(scopes) where scopes.isEmpty:
                    EmptyState(message: DappCopy.shadowAccountsEmpty)

                case let .listed(scopes):
                    MenuGroup {
                        ForEach(Array(scopes.enumerated()), id: \.offset) { _, scope in row(scope) }
                    }
                }
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .task(id: store.activeRecord?.id) {
            records = store.shadowScopes()
        }
    }

    private func row(_ scope: Strk20ShadowScope) -> some View {
        let tone = scope.current ? skin.text : skin.muted
        return VStack(alignment: .leading, spacing: BrambleSpace.xxs) {
            Text(scope.origin)
                .brambleText(BrambleTypeScale.mono, weight: BrambleWeight.semibold, mono: true)
                .foregroundStyle(tone)
            Text(scope.label)
                .brambleText(BrambleTypeScale.body)
                .foregroundStyle(tone)
            if !scope.nonces.isEmpty {
                Text(ShadowAccounts.nonces(scope))
                    .brambleText(BrambleTypeScale.mono, mono: true)
                    .foregroundStyle(skin.muted)
            }
            if !scope.current {
                Text(ShadowAccounts.otherAnonymizer(scope))
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(BrambleMetrics.MenuRow.padding)
        .padding(.vertical, BrambleSpace.md)
        .accessibilityElement(children: .combine)
    }
}
