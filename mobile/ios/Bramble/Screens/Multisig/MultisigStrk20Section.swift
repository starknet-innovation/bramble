import BrambleCore
import SwiftUI

/// A shared account's "Private balances" (`multisig-strk20-key-view.ts`): the note that the
/// viewing key reveals all of this multisig's private activity, the key's status, the balances it
/// reads, Create, Share and Drop, and while held the private actions
/// (`MultisigStrk20ActionsView`). `MultisigStrk20Key` decides; this only draws.
struct MultisigStrk20Section: View {
    @Environment(\.skin) private var skin
    let model: MultisigStrk20Key
    let network: NetworkInfo
    /// The multisig's address, and the tracked tokens a deposit can take.
    let address: String
    let tokens: [TokenConfig]

    var body: some View {
        let canWrite = MultisigStrk20Key.canWrite
        if MultisigStrk20Key.shows(model.phase, network: network.network, canWrite: canWrite) {
            VStack(alignment: .leading, spacing: BrambleSpace.md) {
                Text(MultisigSetupCopy.strk20Title).brambleText(BrambleTypeScale.body, weight: BrambleWeight.bold)
                Text(MultisigSetupCopy.strk20KeyNote).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
                switch model.phase {
                case .loading:
                    StatusLine(text: MultisigSetupCopy.strk20Loading)

                case .failed:
                    retry

                case .ready(let status):
                    StatusLine(text: MultisigStrk20Key.line(status, dropArmed: model.dropArmed))
                    if status == .held {
                        balances
                        MultisigStrk20ActionsView(
                            model: model.actions,
                            reading: model.balances.reading,
                            network: network,
                            address: address,
                            tokens: tokens
                        )
                    }
                    controls(MultisigStrk20Key.controls(status, canWrite: canWrite))
                }
                StatusLine(text: model.result, tone: model.failed ? .danger : .muted)
            }
            .padding(BrambleSpace.lg)
            .background(skin.panel, in: RoundedRectangle(cornerRadius: BrambleRadius.lg, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityLabel(MultisigSetupCopy.strk20Title)
        }
    }

    /// The extension's `loadFailed` line, with the control it asks for.
    private var retry: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            StatusLine(text: MultisigSetupCopy.strk20LoadFailed, tone: .danger)
            PillButton(PrivacyCopy.retry, kind: .ghost, icon: .refresh, small: true) { Task { await model.load() } }
        }
    }

    /// The read's tokens and their private amounts while registered; loading, or the retry.
    @ViewBuilder private var balances: some View {
        switch model.balances.reading {
        case .loading:
            StatusLine(text: MultisigSetupCopy.strk20Loading)

        case .failed:
            retry

        case .settled(registration: .registered):
            if let rows = model.balances.state?.balances, !rows.isEmpty {
                MenuGroup {
                    ForEach(rows, id: \.tokenAddress) { row in
                        HStack(spacing: BrambleSpace.md) {
                            TokenMark(address: row.tokenAddress, symbol: row.symbol)
                            Text(row.symbol).brambleText(BrambleTypeScale.row, weight: BrambleWeight.medium)
                            Spacer()
                            Text("\(row.formatted) \(row.symbol)")
                                .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                        }
                        .padding(BrambleMetrics.MenuRow.padding)
                        .frame(minHeight: BrambleSize.row)
                    }
                }
            }

        default:
            EmptyView()
        }
    }

    private func controls(_ controls: [MultisigStrk20Key.Control]) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            ForEach(controls, id: \.self) { control in
                switch control {
                case .create:
                    PillButton(MultisigSetupCopy.strk20CreateKey, kind: .secondary, busy: model.busy == .create) {
                        model.create()
                    }

                case .share:
                    PillButton(
                        MultisigSetupCopy.strk20ShareKey,
                        kind: .secondary,
                        icon: .send,
                        busy: model.busy == .share
                    ) { model.share() }

                case .drop:
                    PillButton(MultisigSetupCopy.strk20DropKey, kind: .danger, busy: model.busy == .drop) {
                        model.drop()
                    }
                }
            }
        }
        .disabled(model.busy != nil)
    }
}
