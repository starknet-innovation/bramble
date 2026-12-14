import BrambleCore
import SwiftUI

/// "Find my other accounts" (`find-accounts-ui.ts`): rescans the phrase this wallet already holds
/// and adds the picks with `importOwnAccounts`. First run's scan fields, unchanged; rows already in
/// the wallet are listed but cannot be picked. Opening, leaving and a network switch each drop the
/// core's scan, so no row or pick outlives the screen or its network. Offered only when the wallet
/// has a phrase and has finished first-run recovery (`WalletStore.canFindOwnAccounts`).
struct FindAccountsView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.scenePhase) private var phase
    let back: () -> Void
    let added: () -> Void
    @State private var driver: RecoveryScanDriver?
    @State private var result: String?
    @State private var adding = false

    var body: some View {
        // The groups can list dozens of rows; the sheet scrolls rather than clipping them.
        ScrollView {
            content
        }
        .scrollDismissesKeyboard(.interactively)
        .onAppear { if driver == nil { store.core.recoveryScanReset() } }
        .onDisappear(perform: stop)
        .onChange(of: phase) { _, next in if next == .background { driver?.cancel() } }
        .onChange(of: store.network) { _, _ in if driver != nil { search() } }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Onboarding.fieldsGap) {
            FlowHeader(
                title: "Find my other accounts",
                subtitle: "Search this wallet's accounts on \(store.networkInfo.name)",
                back: back
            )
            Text("Only accounts derived from this wallet's own phrase are searched.")
                .brambleText(BrambleTypeScale.caption)
                .foregroundStyle(skin.muted)
            if let driver {
                // A new search is a new driver: the fields' own state (open groups, index) resets too.
                RecoveryScanFields(driver: driver).id(ObjectIdentifier(driver))
                PillButton("Add selected accounts", busy: adding) { add(driver) }
                    .disabled(driver.selected.isEmpty || driver.scanning || driver.finding)
            } else {
                PillButton("Search for accounts", icon: .search) { search() }
            }
            StatusLine(text: result, tone: .danger)
        }
    }

    /// Starts (or restarts) the scan on the current network with a fresh driver and empty picks.
    private func search() {
        let replaced = driver?.cancel()
        result = nil
        let next = RecoveryScanDriver(core: store.core, rpc: store.rpc)
        driver = next
        next.run(on: store.networkInfo, after: replaced)
    }

    private func stop() {
        driver?.cancel()
        store.core.recoveryScanReset()
    }

    private func add(_ driver: RecoveryScanDriver) {
        guard !adding, !driver.selected.isEmpty else { return }
        adding = true
        result = nil
        Task {
            defer { adding = false }
            do {
                let count = try await driver.restore(on: store.networkInfo, own: true)
                store.scheduleIdleLock()
                await store.reloadAccounts()
                await store.refreshBalances(reset: true)
                store.notify("\(count) account\(count == 1 ? "" : "s") restored")
                added()
            } catch {
                let message = RecoveryScanDriver.failure(error, context: "Account recovery failed")
                result = message
                store.toast = message
            }
        }
    }
}
