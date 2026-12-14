import BrambleCore
import SwiftUI

/// The private-balance section's actions while the key is held (`multisig-strk20-key-view.ts`):
/// Register or Deposit, Deposit's form (token, amount, Continue), the CallSet cards with Sign, Share
/// or Continue, and the last action's line. `MultisigStrk20Actions` decides; this only draws.
struct MultisigStrk20ActionsView: View {
    @Environment(\.skin) private var skin
    let model: MultisigStrk20Actions
    let reading: PrivacyReading
    let network: NetworkInfo
    /// The multisig's address, which every card names first.
    let address: String
    /// The tracked tokens a deposit can take.
    let tokens: [TokenConfig]
    @State private var depositing = false
    @State private var tokenId: String?
    @State private var amount = ""

    var body: some View {
        let capabilities = PrivacyWrites.capabilities
        VStack(alignment: .leading, spacing: BrambleSpace.md) {
            entries(MultisigStrk20Actions.entries(reading, capabilities: capabilities))
            if depositing { depositForm }
            ForEach(model.cards, id: \.id) { card in
                cardView(card, canWrite: capabilities.canRegister || capabilities.canShield)
            }
            StatusLine(text: model.result, tone: model.failed ? .danger : .muted)
        }
    }

    private func entries(_ entries: [MultisigStrk20Actions.Busy]) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            ForEach(entries, id: \.self) { entry in
                if entry == .register {
                    PillButton(MultisigSetupCopy.strk20Register, kind: .secondary, busy: model.busy == .register) {
                        model.register()
                    }
                } else {
                    PillButton(MultisigSetupCopy.strk20Deposit, kind: .secondary, busy: model.busy == .deposit) {
                        depositing = true
                    }
                }
            }
        }
        .disabled(model.busy != nil)
    }

    private var depositForm: some View {
        let selected = tokenId ?? tokens.first?.id
        let token = tokens.first { $0.id == selected }
        return VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            Eyebrow(text: MultisigSetupCopy.strk20Token)
            MenuGroup {
                ForEach(tokens, id: \.id) { token in
                    MenuRow(icon: nil, title: token.symbol, selected: token.id == selected) { tokenId = token.id }
                }
            }
            BrambleField(
                label: MultisigSetupCopy.proposeAmount,
                placeholder: "0",
                text: $amount,
                mono: true,
                keyboard: .decimalPad
            )
            PillButton(MultisigSetupCopy.strk20Continue, kind: .secondary, busy: model.busy == .deposit) {
                guard let token else { return }
                model.deposit(token: token.address, amount: amount.replacingOccurrences(of: ",", with: "."))
            }
            .disabled(token == nil || amount.isEmpty || model.busy != nil)
        }
    }

    /// One CallSet as the extension's card shows it: the title, the facts the digest covers, then
    /// its one control (a relayed send's Send is not offered here).
    private func cardView(_ card: Strk20CallSetReview, canWrite: Bool) -> some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xs) {
            Text(MultisigStrk20CardText.title).brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
            ForEach(MultisigStrk20CardText.lines(card, network: network, address: address), id: \.self) { line in
                Text(line).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
            if canWrite { cardControl(card) }
        }
        .padding(BrambleSpace.md)
        .background(skin.sunken, in: RoundedRectangle(cornerRadius: BrambleRadius.md, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func cardControl(_ card: Strk20CallSetReview) -> some View {
        let busy = model.busy == .card(card.id)
        Group {
            if MultisigStrk20Actions.continues(card) {
                PillButton(MultisigSetupCopy.strk20Continue, kind: .secondary, busy: busy, small: true) {
                    model.resume(card)
                }
            } else if card.offer == .sign {
                PillButton(MultisigSetupCopy.reviewStrk20Sign, kind: .secondary, busy: busy, small: true) {
                    model.sign(card)
                }
            } else if card.offer == .share {
                PillButton(MultisigSetupCopy.strk20Share, kind: .secondary, icon: .send, busy: busy, small: true) {
                    model.share(card)
                }
            }
        }
        .disabled(model.busy != nil)
    }
}

/// A CallSet card's words: the extension's `reviewMultisigStrk20Calls` (`privacy/multisig/call-review.ts`,
/// `review-scope.ts`), decoded by the core from what the digest covers, never a sender's label.
enum MultisigStrk20CardText {
    static let title = "Privacy pool · compile_actions"
    private static let feltDigits = 64

    static func lines(_ card: Strk20CallSetReview, network: NetworkInfo, address: String) -> [String] {
        let head = ["Account \(padded(address))", "Network \(network.name)"]
        let value = amount(card, network: network)
        let party = card.recipient.map { sameAddress($0, address) ? "this multisig" : padded($0) }
        let action: String? = switch card.kind {
        case .register:
            "Register this multisig's private balance"

        case .deposit:
            value.map { "Deposit \($0)" }

        case .withdraw:
            value.flatMap { value in party.map { "Withdraw \(value) to \($0)" } }

        case .transfer:
            value.flatMap { value in
                card.recipient.map { recipient in
                    sameAddress(recipient, address)
                        ? "Keep \(value) in this multisig"
                        : "Send \(value) to \(padded(recipient))"
                }
            }
        }
        return head + (action.map { [$0] } ?? [])
    }

    /// `1.5 STRK` in the token's own decimals; nil for a token this network does not bundle.
    private static func amount(_ card: Strk20CallSetReview, network: NetworkInfo) -> String? {
        guard let raw = card.amount, let address = card.tokenAddress,
              let token = network.tokens.first(where: { sameAddress($0.address, address) }),
              let text = try? formatTokenAmount(raw: raw, decimals: token.decimals, maxFraction: token.decimals)
        else { return nil }
        return "\(text) \(token.symbol)"
    }

    /// `addressText`: the felt at its full 64-digit width.
    static func padded(_ felt: String) -> String {
        let digits = felt.lowercased().dropFirst(felt.hasPrefix("0x") ? "0x".count : 0)
        return "0x" + String(repeating: "0", count: max(0, feltDigits - digits.count)) + digits
    }

    private static func sameAddress(_ lhs: String, _ rhs: String) -> Bool { padded(lhs) == padded(rhs) }
}
