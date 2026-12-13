import BrambleCore
import SwiftUI

/// `relaySection` (`relay-rows.ts`): the messages this device signed for a site or relayer, above
/// the transaction feed and never inside it, so the feed's filters, search, sort, count and export
/// never touch them. Nothing renders when there are none. Every word on a row is the core's.
struct RelaySignatureSection: View {
    @Environment(\.skin) private var skin
    let rows: [RelaySignatureRow]

    var body: some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: BrambleSpace.md) {
                Text("Signed for relay")
                    .brambleText(BrambleTypeScale.body, weight: BrambleWeight.medium)
                    .foregroundStyle(skin.muted)
                    .padding(.horizontal, BrambleSpace.lg)
                    .accessibilityAddTraits(.isHeader)
                VStack(spacing: BrambleSpace.xs) {
                    ForEach(rows, id: \.messageHash) { row in
                        RelaySignatureRowView(row: row)
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("relay-section")
        }
    }
}

/// `relayRow`: a disclosure whose summary is the key glyph, the site (plain text, never a link) and
/// the status, in the status hue. Opening it lists the status note, the call count, when it was
/// signed, its deadline, the fee and the message hash, each only when the core supplies it.
private struct RelaySignatureRowView: View {
    @Environment(\.skin) private var skin
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let row: RelaySignatureRow
    @State private var open = false

    private enum Layout {
        /// Size of the key glyph beside the site; matches the activity row's kind glyph.
        static let glyphSize: CGFloat = 16
        /// The disclosure mark turns to point down while the row is open.
        static let openMarkDegrees: Double = 90
    }

    /// The expansion's fact labels (`portfolio.relay.*`, `portfolio.activity.*`).
    private enum FactLabel {
        static let status = "Status"
        static let calls = "Calls"
        static let signed = "Signed"
        static let validUntil = "Valid until"
        static let networkFee = "Network fee"
        static let messageHash = "Message hash"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xs) {
            summary
            if open {
                facts.padding(.leading, Layout.glyphSize + BrambleSpace.sm)
            }
        }
        .padding(.vertical, BrambleSpace.sm)
        .padding(.horizontal, BrambleSpace.lg)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("relay-row-\(row.messageHash)")
    }

    /// The status hue: a used nonce reads as settled, a live signature as pending, an expired one
    /// as neutral.
    private var hue: Color {
        switch row.status {
        case .nonceUsed:
            skin.positive

        case .signed:
            skin.warning

        case .expired:
            skin.muted
        }
    }

    private var summary: some View {
        Button {
            withAnimation(activityDisclosureMotion(reduceMotion: reduceMotion)) { open.toggle() }
        } label: {
            HStack(spacing: BrambleSpace.sm) {
                BrambleIcon(.keyRound, size: Layout.glyphSize)
                    .foregroundStyle(hue)
                    .accessibilityHidden(true)
                Text(row.origin)
                    .brambleText(BrambleTypeScale.row, weight: BrambleWeight.medium)
                    .foregroundStyle(skin.text)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(row.statusText)
                    .brambleText(
                        BrambleTypeScale.caption,
                        weight: BrambleWeight.medium,
                        tracking: BrambleTracking.caption
                    )
                    .foregroundStyle(hue)
                    .lineLimit(1)
                BrambleIcon(.chevronRight)
                    .foregroundStyle(skin.muted)
                    .rotationEffect(.degrees(open ? Layout.openMarkDegrees : 0))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.label)
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityAddTraits(.isButton)
    }

    private var facts: some View {
        let lines: [(label: String, value: String)] = [
            (FactLabel.status, row.note),
            (FactLabel.calls, String(row.callCount)),
            (FactLabel.signed, row.signed),
            (FactLabel.validUntil, row.validUntil),
            (FactLabel.networkFee, row.fee)
        ]
        return VStack(spacing: 0) {
            ForEach(lines.filter { !$0.value.isEmpty }, id: \.label) { line in
                ActivityFact(label: line.label) { ActivityFactText(text: line.value) }
            }
            ActivityFact(label: FactLabel.messageHash) {
                ActivityFactText(text: row.messageHash, mono: true)
            }
        }
    }
}
