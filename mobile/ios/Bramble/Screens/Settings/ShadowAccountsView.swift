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
        scope.nonces.map { ShadowBalances.label($0) }.joined(separator: ", ")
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

    /// Check balances: `scope`'s shadow accounts and tracked balances, read on the active network's
    /// RPC endpoint. The read links these addresses at the node, so it runs only on a tap.
    func checkShadowBalances(_ scope: Strk20ShadowScope) async -> ShadowBalances.Outcome {
        guard let account = activeRecord else { return .failed(ShadowBalances.unavailable) }
        let preferences = portfolio.preferences
        let endpoint = RpcEndpoint(network: networkInfo, transport: rpc.transport)
        let open = { [core] in
            try core.prepareStrk20ShadowBalances(
                accountId: account.id, origin: scope.origin, label: scope.label, preferences: preferences
            )
        }
        return await ShadowBalances.run(open, endpoint: endpoint)
    }

    /// Sweep for the shadow account at `nonce` of `scope`, on the private-send relay path.
    func makeSweep(_ scope: Strk20ShadowScope, nonce: String) -> Strk20Sweep? {
        guard let account = activeRecord else { return nil }
        let info = networkInfo
        let core = core
        let preferences = portfolio.preferences
        let transports = PrivacyTransports.launch(rpc: rpc.transport)
        // A fixture launch answers the price read too, so it stays off the network.
        let http = transports.privacy as? PortfolioTransport ?? BoundedHttp.shared
        let driver = Strk20ProofDriver(
            endpoint: RpcEndpoint(network: info, transport: transports.rpc),
            network: info.network,
            privacy: transports.privacy,
            http: http
        )
        let open = {
            try core.prepareStrk20ShadowSweep(
                accountId: account.id, origin: scope.origin, label: scope.label, nonce: nonce, preferences: preferences
            )
        }
        return Strk20Sweep(driver: driver, tokens: info.tokens, open: open) { [weak self] in
            // Start the poll first: a screen that leaves cancels this callback at its next await.
            self?.settlePrivacy()
            await self?.refreshPrivacy()
            await self?.refreshBalances()
        }
    }
}

/// `shadowAccountsFlow`: one row per recorded scope with its site, label and nonces. A scope
/// recorded under another anonymizer is listed in muted text with the reason it cannot be reached;
/// any other has Check balances, which lists its shadow accounts, each with Sweep while it holds a
/// tracked token and private sends are on.
struct ShadowAccountsView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.dismiss) private var dismiss
    /// nil until read.
    @State private var records: ShadowAccounts.Records?
    /// Each checked scope's read, by `origin label`; absent until its Check balances.
    @State private var checks: [String: ShadowBalances.Outcome] = [:]
    @State private var checking: Set<String> = []
    @State private var sweeping: Strk20Sweep?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
                FlowHeader(title: DappCopy.shadowAccountsTitle, network: store.networkLabel) { dismiss() }
                Text(DappCopy.shadowAccountsReadReason)
                    .brambleText(BrambleTypeScale.body)
                    .foregroundStyle(skin.muted)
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
            checks = [:]
            records = store.shadowScopes()
        }
        // A sweep may have moved what a read listed and recorded a scan-window nonce: drop every
        // read and re-read the records, as Android does.
        .sheet(item: $sweeping, onDismiss: reload) { sweep in
            ShadowSweepView(model: sweep) {
                sweeping = nil
                store.tab = .activity
                dismiss()
            } leave: {
                sweeping = nil
            }
            .interactiveDismissDisabled(sweep.stage == .working)
        }
    }

    private func reload() {
        checks = [:]
        records = store.shadowScopes()
    }

    private func check(_ scope: Strk20ShadowScope, key: String) {
        let account = store.activeRecord?.id
        checking.insert(key)
        Task {
            let outcome = await store.checkShadowBalances(scope)
            checking.remove(key)
            // A switch mid-read cleared `checks`: this read belongs to the other account.
            if store.activeRecord?.id == account { checks[key] = outcome }
        }
    }

    private func row(_ scope: Strk20ShadowScope) -> some View {
        let tone = scope.current ? skin.text : skin.muted
        let key = scope.origin + " " + scope.label
        return VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            VStack(alignment: .leading, spacing: BrambleSpace.xxs) {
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
            .accessibilityElement(children: .combine)
            if scope.current {
                PillButton(DappCopy.shadowAccountsCheck, kind: .secondary, busy: checking.contains(key), small: true) {
                    check(scope, key: key)
                }
                if let outcome = checks[key] {
                    let canSweep = PrivacyWrites.capabilities.canSendPrivately
                    ShadowBalancesList(outcome: outcome, canSweep: canSweep) { nonce in
                        sweeping = store.makeSweep(scope, nonce: nonce)
                        sweeping?.begin()
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(BrambleMetrics.MenuRow.padding)
        .padding(.vertical, BrambleSpace.md)
    }
}
