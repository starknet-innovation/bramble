import BrambleCore
import SwiftUI

/// `data-onboarding-step="recovery-accounts"`: Bramble, Ready and Braavos accounts searched to the
/// gap limit past the last active index, active ones selected, an advanced manual index, and one
/// atomic restore.
/// Restore needs only a selection (`refreshGate`): the extension dropped the Mainnet
/// acknowledgement that used to gate it.
///
/// **Decision:** no "Back to passphrase". Mobile seals the vault at the passphrase step (with
/// recovery pending) so a kill or lock resumes here; there is no earlier step to return to.
struct FindAccountsStep: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.scenePhase) private var phase
    let done: () -> Void
    @State private var driver: RecoveryScanDriver?
    @State private var result: String?
    @State private var restoring = false

    private static let lede = "Accounts with on-chain activity are selected automatically."

    var body: some View {
        OnboardingStep(icon: .wallet, title: "Find your accounts", lede: Self.lede) {
            VStack(alignment: .leading, spacing: BrambleMetrics.Onboarding.fieldsGap) {
                RecoveryScanFields(driver: driver)
                StatusLine(text: result)
            }
        } cta: {
            PillButton("Restore selected accounts", busy: restoring) { restore() }
                .disabled((driver?.selected.isEmpty ?? true) || driver?.scanning == true || driver?.finding == true)
        }
        .task {
            guard driver == nil else { return }
            let next = RecoveryScanDriver(core: store.core, rpc: store.rpc)
            driver = next
            next.run(on: store.networkInfo)
        }
        .onChange(of: phase) { _, next in if next == .background { driver?.cancel() } }
        .onDisappear { driver?.cancel() }
    }

    private func restore() {
        guard let driver, !driver.selected.isEmpty else { return }
        restoring = true
        result = "Restoring the selected accounts into your encrypted vault…"
        Task {
            do {
                let count = try await driver.restore(on: store.networkInfo)
                store.notify("\(count) account\(count == 1 ? "" : "s") restored")
                done()
            } catch {
                let message = RecoveryScanDriver.failure(error, context: "Account recovery failed")
                result = message
                store.toast = message
                restoring = false
            }
        }
    }
}

/// The scan fields first run and "Find my other accounts" share (`recovery-account-ui.ts`): the
/// status with its retry, the three family groups, the address finder, and the advanced manual
/// index.
struct RecoveryScanFields: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    let driver: RecoveryScanDriver?
    @State private var manualIndex = ""
    @State private var manualOpen = false
    @State private var opened: Set<AccountFamily> = []

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Onboarding.fieldsGap) {
            HStack(spacing: BrambleSpace.sm) {
                StatusLine(
                    text: (driver?.status ?? "Ready to search.") + (driver?.selectionNote ?? ""),
                    tone: driver?.failed == true ? .danger : .muted
                )
                .accessibilityIdentifier("recovery-scan-status")
                IconButton(icon: .refresh, label: "Retry account search", tint: skin.muted) {
                    driver?.run(on: store.networkInfo)
                }
                .disabled(busy)
            }
            StatusLine(
                text: "The search asks \(store.networkInfo.name)’s RPC endpoint about each derived address."
            )
            group(.openZeppelin, "Bramble accounts")
            group(.argent, "Ready accounts")
            group(.braavos, "Braavos accounts")
            if let driver {
                // A restart clears the pasted text and its line (`addressFinder.reset()`).
                AddressFinder(driver: driver) { opened.insert($0) }.id(driver.generation)
            }
            Disclosure(title: "Advanced manual index", isOpen: $manualOpen) { manual }
        }
    }

    /// A scan or a write is running: the scan controls wait.
    private var busy: Bool { driver?.scanning == true || driver?.restoring == true }

    private func rows(_ family: AccountFamily) -> [RecoveryCandidate] {
        (driver?.candidates ?? [])
            .filter { $0.family == family }
            .enumerated()
            .sorted { ($0.element.accountIndex, $0.offset) < ($1.element.accountIndex, $1.offset) }
            .map(\.element)
    }

    /// One family's disclosure; it opens itself the first time it has a detected account.
    private func group(_ family: AccountFamily, _ title: String) -> some View {
        let rows = rows(family)
        let detected = rows.filter { $0.deployed || $0.funded }.count
        let isOpen = Binding(
            get: { opened.contains(family) },
            set: { if $0 { opened.insert(family) } else { opened.remove(family) } }
        )
        let summary = detected > 0 ? "\(detected) \(detected == 1 ? "account" : "accounts") detected" : nil
        return Disclosure(title: title, summary: summary, isOpen: isOpen) {
            VStack(alignment: .leading, spacing: BrambleSpace.xs) {
                ForEach(rows, id: \.key) { candidate in CandidateRow(candidate: candidate, driver: driver) }
            }
        }
        .onChange(of: detected) { _, count in
            if count > 0, !opened.contains(family) { opened.insert(family) }
        }
    }

    private var manual: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Onboarding.fieldsGap) {
            BrambleField(label: "Account index", placeholder: "0", text: $manualIndex)
                .keyboardType(.numberPad)
            PillButton("Check this index", kind: .secondary) {
                guard let index = UInt32(manualIndex), index <= recoveryLimits().maxIndex else {
                    store.toast = "Enter a valid non-negative account index"
                    return
                }
                driver?.run(on: store.networkInfo, manual: index)
            }
            .disabled(busy)
        }
    }
}

/// "Can't find it? Paste the account address" (`address-finder-view.ts`, `recovery-address-ui.ts`):
/// the core looks the address up and proves this wallet's phrase controls it; a match joins its
/// family's group, which opens. Addresses only: an explorer link reads as not an address (the
/// core has no export that reads one yet), so the field is labelled "Account address".
private struct AddressFinder: View {
    @Environment(WalletStore.self) private var store
    let driver: RecoveryScanDriver
    let reveal: (AccountFamily) -> Void
    @State private var isOpen = false
    @State private var pasted = ""
    @State private var line: String?

    private static let maxLength = 200

    var body: some View {
        Disclosure(title: "Can't find it? Paste the account address", isOpen: $isOpen) {
            VStack(alignment: .leading, spacing: BrambleMetrics.Onboarding.fieldsGap) {
                BrambleField(label: "Account address", placeholder: "0x…", text: bounded, mono: true)
                    .disabled(driver.finding)
                    .onSubmit(find)
                StatusLine(text: "On \(store.networkInfo.name)")
                PillButton("Find account", kind: .secondary, busy: driver.finding) { find() }
                    .disabled(driver.scanning || driver.finding || driver.restoring)
                StatusLine(text: driver.finding ? "Checking this account. This can take a few seconds." : line)
                    .accessibilityIdentifier("recovery-address-result")
            }
        }
    }

    private var bounded: Binding<String> {
        Binding { pasted } set: { pasted = String($0.prefix(Self.maxLength)) }
    }

    private func find() {
        // Return in the field searches too (the extension's Enter, Android's `onSubmit`).
        guard !driver.scanning, !driver.finding, !driver.restoring else { return }
        line = nil
        Task {
            let before = driver.found.count
            let answer = await driver.find(pasted, on: store.networkInfo)
            if driver.found.count > before, let row = driver.found.last { reveal(row.family) }
            line = answer.isEmpty ? nil : answer
        }
    }
}

/// `.select-row`: a checkbox, the row title, the truncated address in mono, and the hint.
private struct CandidateRow: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    let candidate: RecoveryCandidate
    let driver: RecoveryScanDriver?

    private enum Layout {
        /// Drops the checkbox to the title's first baseline.
        static let checkBoxTop: CGFloat = 2
        static let copyGap: CGFloat = 2
        /// A row that cannot be selected is shown dimmed.
        static let unselectableOpacity = 0.5
    }

    var body: some View {
        let checked = driver?.selected.contains(candidate.key) == true
        Button {
            guard let driver, driver.toggle(candidate) == false else { return }
            store.toast = "Choose at most \(recoveryLimits().maxSelections) accounts. Uncheck one to add another."
        } label: {
            HStack(alignment: .top, spacing: BrambleSpace.sm) {
                CheckBox(isOn: checked).padding(.top, Layout.checkBoxTop)
                VStack(alignment: .leading, spacing: Layout.copyGap) {
                    Text(candidate.title).brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                    Text(candidate.shortAddress)
                        .brambleText(BrambleTypeScale.caption, mono: true)
                        .foregroundStyle(skin.muted)
                    Text(candidate.hint).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
                    if let note = candidate.note {
                        Text(note).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.danger)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, BrambleSpace.xs)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!candidate.selectable)
        .opacity(candidate.selectable ? 1 : Layout.unselectableOpacity)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(candidate.title), \(candidate.shortAddress)")
        .accessibilityValue([candidate.hint, candidate.note].compactMap(\.self).joined(separator: ", "))
        .accessibilityAddTraits(checked ? [.isButton, .isSelected] : .isButton)
    }
}
