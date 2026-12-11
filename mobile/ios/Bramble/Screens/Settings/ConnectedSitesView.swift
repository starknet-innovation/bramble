import BrambleCore
import SwiftUI

/// What the connected-sites screen knows (`ConnectedSitesState` in `support-flows.ts`): the sites,
/// or that the read has not landed, or that it failed. A failed read is never shown as no sites:
/// that claim needs an answer, and it would hide the disconnect controls.
@MainActor
@Observable
final class ConnectedSitesModel {
    enum State: Equatable {
        case loading, failed
        case loaded([ConnectedSite])
    }

    /// One account a site was given, named as the wallet shows it elsewhere, with its full address.
    struct Entry: Equatable {
        let id: String
        let name: String
        let address: String
    }

    private(set) var state: State = .loading
    @ObservationIgnored private let read: () throws -> [ConnectedSite]
    @ObservationIgnored private let revoke: (_ origin: String, _ accountId: String?) throws -> [ConnectedSite]
    @ObservationIgnored private let notify: (String) -> Void
    @ObservationIgnored private let fail: (String) -> Void

    init(
        read: @escaping () throws -> [ConnectedSite],
        revoke: @escaping (_ origin: String, _ accountId: String?) throws -> [ConnectedSite],
        fail: @escaping (String) -> Void,
        notify: @escaping (String) -> Void
    ) {
        self.read = read
        self.revoke = revoke
        self.notify = notify
        self.fail = fail
    }

    /// The store's sites: a revoke goes through its one dapp session, which then tells the open page.
    static func live(_ store: WalletStore) -> ConnectedSitesModel {
        ConnectedSitesModel(
            read: { try store.dappRequests.connectedSites() },
            revoke: { try store.dappRequests.revoke(origin: $0, accountId: $1, shown: store.network) },
            fail: { store.toast = $0 },
            notify: store.notify
        )
    }

    func load() {
        do {
            state = .loaded(try read())
        } catch {
            state = .failed
        }
    }

    /// Disconnects `accountId` from `origin`, or the whole site when nil (`bindConnectedSites`).
    func disconnect(origin: String, accountId: String?) {
        do {
            state = .loaded(try revoke(origin, accountId))
            notify(accountId == nil ? DappCopy.sitesSiteDisconnected : DappCopy.sitesAccountDisconnected)
        } catch {
            fail(DappCopy.sitesRevokeFailed)
            // Half a revoke may have landed: show what the core holds now.
            load()
        }
    }

    /// `siteEntries`: each id named from the wallet's records; an id it no longer holds still shows
    /// the address it carries.
    static func entries(_ site: ConnectedSite, records: [AccountRecord], multisigs: [MultisigRecord]) -> [Entry] {
        site.accounts.map { account in
            if account.multisig {
                let record = multisigs.first { $0.id == account.id }
                return Entry(
                    id: account.id,
                    name: record?.name ?? DappCopy.sitesMultisigAccount,
                    address: record?.address ?? account.address
                )
            }
            let record = records.first { $0.id == account.id }
            return Entry(
                id: account.id,
                name: record?.displayName ?? DappCopy.sitesAccountGone,
                address: record?.address ?? account.address
            )
        }
    }
}

/// `connectedSitesFlow` (`support-flows.ts`), from Settings › Connected sites: every site the
/// person connected, whichever account is active, each with the accounts it was given. Each
/// account disconnects on its own; "Disconnect all" appears once a site has more than one.
struct ConnectedSitesView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.dismiss) private var dismiss
    @State private var model: ConnectedSitesModel?

    private var subtitle: String? {
        guard case let .loaded(sites)? = model?.state else { return nil }
        return DappCopy.sitesCount.replacingOccurrences(of: "{count}", with: String(sites.count))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
                FlowHeader(title: DappCopy.sitesTitle, subtitle: subtitle) { dismiss() }
                Text(DappCopy.sitesHint)
                    .brambleText(BrambleTypeScale.body)
                    .foregroundStyle(skin.muted)
                if let model { content(model) }
            }
            .padding(BrambleMetrics.Screen.shellPadding)
        }
        .task {
            let live = ConnectedSitesModel.live(store)
            model = live
            live.load()
        }
    }

    @ViewBuilder
    private func content(_ model: ConnectedSitesModel) -> some View {
        switch model.state {
        case .loading:
            EmptyState(message: DappCopy.sitesLoading)

        case .failed:
            ErrorPanel(
                message: DappCopy.sitesLoadFailed,
                retryLabel: DappCopy.sitesTryAgain,
                retryHint: DappCopy.sitesRetryLabel
            ) { model.load() }

        case let .loaded(sites) where sites.isEmpty:
            EmptyState(message: DappCopy.sitesEmpty)

        case let .loaded(sites):
            ForEach(sites, id: \.origin) { site in
                SiteSection(
                    site: site,
                    entries: ConnectedSitesModel.entries(
                        site,
                        records: store.allRecords,
                        multisigs: store.coordination.multisigs
                    )
                ) { model.disconnect(origin: site.origin, accountId: $0) }
            }
        }
    }
}

/// `connectedSiteRow`: the origin and how many accounts it sees, each account with its own
/// Disconnect, and "Disconnect all" when there is a choice.
private struct SiteSection: View {
    @Environment(\.skin) private var skin
    let site: ConnectedSite
    let entries: [ConnectedSitesModel.Entry]
    /// An account id, or nil for the whole site.
    let disconnect: (String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Section.gap) {
            VStack(alignment: .leading, spacing: BrambleSpace.xxs) {
                Text(site.origin)
                    .brambleText(BrambleTypeScale.mono, weight: BrambleWeight.semibold, mono: true)
                    .accessibilityAddTraits(.isHeader)
                Text(shared)
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
            MenuGroup {
                ForEach(entries, id: \.id) { entry in row(entry) }
            }
            if entries.count > 1 {
                PillButton(DappCopy.sitesDisconnectAll, kind: .danger, small: true) { disconnect(nil) }
                    .fixedSize()
                    .accessibilityLabel(
                        DappCopy.sitesDisconnectSite.replacingOccurrences(of: "{origin}", with: site.origin)
                    )
            }
        }
    }

    private var shared: String {
        (site.accounts.count == 1 ? DappCopy.sitesSharedOne : DappCopy.sitesSharedMany)
            .replacingOccurrences(of: "{count}", with: String(site.accounts.count))
    }

    private func row(_ entry: ConnectedSitesModel.Entry) -> some View {
        HStack(alignment: .center, spacing: BrambleSpace.sm) {
            VStack(alignment: .leading, spacing: BrambleSpace.xxs) {
                Text(entry.name)
                    .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                    .lineLimit(1)
                Text(shortAddress(entry.address))
                    .brambleText(BrambleTypeScale.mono, mono: true)
                    .foregroundStyle(skin.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            PillButton(DappCopy.sitesDisconnect, kind: .danger, small: true) { disconnect(entry.id) }
                .fixedSize()
                .accessibilityLabel(
                    DappCopy.sitesDisconnectAccount
                        .replacingOccurrences(of: "{name}", with: entry.name)
                        .replacingOccurrences(of: "{origin}", with: site.origin)
                )
        }
        .padding(BrambleMetrics.MenuRow.padding)
        .padding(.vertical, BrambleSpace.md)
    }
}
