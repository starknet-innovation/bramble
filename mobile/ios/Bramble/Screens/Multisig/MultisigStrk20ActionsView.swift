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
        let entries = MultisigStrk20Actions.entries(reading, capabilities: capabilities, cards: model.cards)
        VStack(alignment: .leading, spacing: BrambleSpace.md) {
            self.entries(entries)
            // The form goes with its entry, so a listed deposit cannot be sent a second time.
            if depositing, entries.contains(.deposit) { depositForm }
            ForEach(model.cards, id: \.id) { card in
                cardView(card, canWrite: MultisigStrk20Actions.writes(card.kind, capabilities: capabilities))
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
                .foregroundStyle(skin.text)
            ForEach(MultisigStrk20CardText.lines(card, network: network, address: address), id: \.self) { line in
                Text(line).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
            // A co-owner signs only what the card shows; without its action line there is nothing to read.
            if canWrite {
                let action = MultisigStrk20CardText.action(card, network: network, address: address)
                cardControl(card, reviewed: action != nil)
            }
        }
        .padding(BrambleSpace.md)
        .background(skin.sunken, in: RoundedRectangle(cornerRadius: BrambleRadius.md, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func cardControl(_ card: Strk20CallSetReview, reviewed: Bool) -> some View {
        let busy = model.busy == .card(card.id)
        Group {
            if MultisigStrk20Actions.continues(card, proposed: model.proposed) {
                PillButton(MultisigSetupCopy.strk20Continue, kind: .secondary, busy: busy, small: true) {
                    model.resume(card)
                }
            } else if card.offer == .sign, reviewed {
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
    static let title = MultisigSetupCopy.reviewStrk20Title
    private static let feltDigits = 64

    /// The generated `reviewStrk20*` lines with their placeholders filled: account, network, `action`.
    static func lines(_ card: Strk20CallSetReview, network: NetworkInfo, address: String) -> [String] {
        let fill = MultisigTxText.fill
        let head = [
            fill(MultisigSetupCopy.reviewStrk20Account, ["account": padded(address)]),
            fill(MultisigSetupCopy.reviewStrk20Network, ["network": network.name])
        ]
        return head + [action(card, network: network, address: address)].compactMap(\.self)
    }

    /// The action line; nil when its token or recipient does not decode, as the extension refuses it.
    static func action(_ card: Strk20CallSetReview, network: NetworkInfo, address: String) -> String? {
        let value = amount(card, network: network)
        let toSelf = card.recipient.map { sameAddress($0, address) }
        let template: String? = switch (card.kind, toSelf) {
        case (.register, _):
            MultisigSetupCopy.reviewStrk20Register

        case (.deposit, _):
            MultisigSetupCopy.reviewStrk20Deposit

        case (.withdraw, true?):
            MultisigSetupCopy.reviewStrk20WithdrawHere

        case (.withdraw, false?):
            MultisigSetupCopy.reviewStrk20Withdraw

        case (.transfer, true?):
            MultisigSetupCopy.reviewStrk20Keep

        case (.transfer, false?):
            MultisigSetupCopy.reviewStrk20Send

        default:
            nil
        }
        let needsValue = card.kind != .register
        guard let template, !needsValue || value != nil else { return nil }
        return MultisigTxText.fill(template, ["value": value ?? "", "recipient": card.recipient.map(padded) ?? ""])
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
