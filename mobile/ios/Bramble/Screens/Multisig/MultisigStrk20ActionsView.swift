import BrambleCore
import SwiftUI

/// The private-balance section's actions while the key is held (`multisig-strk20-key-view.ts`):
/// Register, or Deposit, Transfer and Withdraw; their form (token, amount, a recipient for a send or
/// an unshield); a send's or unshield's review before it is signed; the CallSet cards with Sign,
/// Share, Continue, Send and Refresh; co-owners' relay invites with Sign and Share; "Unlock anyway"
/// after an unknown relay outcome; and the last action's line. `MultisigStrk20Actions` decides; this
/// only draws.
struct MultisigStrk20ActionsView: View {
    @Environment(\.skin) private var skin
    let model: MultisigStrk20Actions
    let reading: PrivacyReading
    let network: NetworkInfo
    /// The multisig's address, which every card names first.
    let address: String
    /// The open form: a deposit, a private send (`.transfer`) or an unshield (`.withdraw`).
    @State private var form: Strk20CallSetKind?
    @State private var tokenId: String?
    @State private var amount = ""
    @State private var recipient = ""

    var body: some View {
        let capabilities = PrivacyWrites.capabilities
        let entries = MultisigStrk20Actions.entries(reading, capabilities: capabilities, cards: model.cards)
        let tokens = model.tokens
        VStack(alignment: .leading, spacing: BrambleSpace.md) {
            self.entries(entries)
            if let draft = model.spend {
                SpendReviewCard(
                    review: draft.review,
                    sender: address,
                    unshields: draft.review.kind == .unshield
                        && MultisigStrk20CardText.same(draft.review.recipient, address),
                    confirmLabel: MultisigSetupCopy.reviewStrk20Sign,
                    edit: model.discardSpend
                ) { model.confirmSpend() }
                .disabled(model.busy != nil)
            } else if let form, !model.cards.contains(where: { !$0.submitted && $0.kind == form }) {
                // The form goes with its entry, so a listed CallSet cannot be sent a second time.
                actionForm(form, tokens: tokens)
            }
            ForEach(model.cards, id: \.id) { card in
                let canWrite = MultisigStrk20Actions.writes(card, capabilities: capabilities, tokens: tokens)
                cardView(card, tokens: tokens, canWrite: canWrite)
            }
            ForEach(model.invites, id: \.id) { invite in
                inviteView(invite, canWrite: MultisigStrk20Actions.invitesWrite(capabilities))
            }
            StatusLine(text: model.result, tone: model.failed ? .danger : .muted)
            if model.unlockOffered { unlock }
        }
    }

    private func entries(_ entries: [MultisigStrk20Actions.Busy]) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            ForEach(entries, id: \.self) { entry in
                switch entry {
                case .register:
                    PillButton(MultisigSetupCopy.strk20Register, kind: .secondary, busy: model.busy == .register) {
                        model.register()
                    }

                case .transfer:
                    PillButton(MultisigSetupCopy.strk20Transfer, kind: .secondary) { open(.transfer) }

                case .withdraw:
                    PillButton(MultisigSetupCopy.strk20Withdraw, kind: .secondary) { open(.withdraw) }

                default:
                    PillButton(MultisigSetupCopy.strk20Deposit, kind: .secondary) { open(.deposit) }
                }
            }
        }
        .disabled(model.busy != nil)
    }

    /// Opens a form; an unshield starts on this multisig's own public address.
    private func open(_ kind: Strk20CallSetKind) {
        model.discardSpend()
        form = kind
        recipient = kind == .withdraw ? address : ""
    }

    /// The extension's form: a tracked token, the amount in token units, a recipient for a send or
    /// an unshield, then Continue (a deposit) or Review (a send or an unshield, reviewed first).
    private func actionForm(_ kind: Strk20CallSetKind, tokens: [TokenConfig]) -> some View {
        let selected = tokenId ?? tokens.first?.id
        let token = tokens.first { $0.id == selected }
        let busy = model.busy == .deposit || model.busy == .transfer || model.busy == .withdraw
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
            if kind != .deposit {
                BrambleField(label: MultisigSetupCopy.proposeTo, placeholder: "0x…", text: $recipient, mono: true)
            }
            PillButton(
                kind == .deposit ? MultisigSetupCopy.strk20Continue
                    : kind == .withdraw ? PrivacyCopy.unshieldReview : SendCopy.reviewLabel,
                kind: .secondary,
                busy: busy
            ) {
                guard let token else { return }
                let units = amount.replacingOccurrences(of: ",", with: ".")
                if kind == .deposit {
                    model.deposit(token: token.address, amount: units)
                } else {
                    model.review(kind, token: token.address, amount: units, recipient: recipient)
                }
            }
            .disabled(token == nil || amount.isEmpty || (kind != .deposit && recipient.isEmpty) || model.busy != nil)
        }
    }

    /// "Unlock anyway" after an unknown relay outcome: the extension's risk, then the control.
    private var unlock: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            Callout(icon: .alert, title: PrivacyCopy.unlockRiskTitle, message: PrivacyCopy.unlockRisk, role: .alert)
            PillButton(PrivacyCopy.unlockConfirm, kind: .danger, busy: model.busy == .unlock, small: true) {
                model.unlockAnyway()
            }
            .disabled(model.busy != nil)
        }
    }

    /// One CallSet as the extension's card shows it: the title, the facts the digest covers (a
    /// relay's fee included), then its controls.
    private func cardView(_ card: Strk20CallSetReview, tokens: [TokenConfig], canWrite: Bool) -> some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xs) {
            Text(MultisigStrk20CardText.title(card)).brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                .foregroundStyle(skin.text)
            // By position: a send to this multisig and its change can read the same.
            let lines = MultisigStrk20CardText.lines(card, network: network, tokens: tokens, address: address)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
            // A co-owner signs only what the card shows; without its action and change lines there is
            // nothing to read.
            // Discard only forgets this device's copy, so it stays when the write controls are withheld.
            let action = MultisigStrk20CardText.action(card, tokens: tokens, address: address)
            let change = MultisigStrk20CardText.change(card, tokens: tokens)
            cardControl(card, writes: canWrite, reviewed: action != nil && !change.contains(nil))
        }
        .padding(BrambleSpace.md)
        .background(skin.sunken, in: RoundedRectangle(cornerRadius: BrambleRadius.md, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    /// A co-owner's relay invite: the core's decoded title and lines (the extension's typed-data
    /// review), then Sign or Share.
    private func inviteView(_ invite: Strk20RelayInviteReview, canWrite: Bool) -> some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xs) {
            Text(invite.title).brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                .foregroundStyle(skin.text)
            // By position: two approvals of the same amount read the same.
            ForEach(Array(invite.lines.enumerated()), id: \.offset) { _, line in
                Text(line).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
            if canWrite {
                let signs = invite.offer == .sign
                PillButton(
                    signs ? MultisigSetupCopy.reviewStrk20Sign : MultisigSetupCopy.strk20Share,
                    kind: .secondary,
                    icon: signs ? nil : .send,
                    busy: model.busy == .card(invite.id),
                    small: true
                ) { signs ? model.sign(invite) : model.share(invite) }
                    .disabled(model.busy != nil)
            }
        }
        .padding(BrambleSpace.md)
        .background(skin.sunken, in: RoundedRectangle(cornerRadius: BrambleRadius.md, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func cardControl(_ card: Strk20CallSetReview, writes: Bool, reviewed: Bool) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            if writes { writeControls(card, reviewed: reviewed) }
            if MultisigStrk20Actions.discards(card, live: model.live) {
                PillButton(MultisigSetupCopy.strk20Discard, kind: .ghost, small: true) { model.discard(card) }
            }
        }
        .disabled(model.busy != nil)
    }

    /// A card's Continue, Sign, Share, Send and Refresh: the controls that need the write capability.
    @ViewBuilder
    private func writeControls(_ card: Strk20CallSetReview, reviewed: Bool) -> some View {
        let busy = model.busy == .card(card.id)
        Group {
            if MultisigStrk20Actions.continues(card, live: model.live) {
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
            } else if card.offer == .send, !card.submitted {
                PillButton(MultisigSetupCopy.homeSend, kind: .secondary, icon: .send, busy: busy, small: true) {
                    model.send(card)
                }
            }
            // ponytail: Refresh only for a relay; an account proof's expiry (wallet-core #366) has no line yet.
            if card.refresh, !card.submitted, MultisigStrk20Actions.relayed(card.kind) {
                PillButton(MultisigSetupCopy.strk20Refresh, kind: .ghost, icon: .refresh, small: true) {
                    model.refresh(card)
                }
            }
        }
    }
}

/// A CallSet card's words: the extension's `reviewMultisigStrk20Calls` (`privacy/multisig/call-review.ts`,
/// `review-scope.ts`), decoded by the core from what the digest covers, never a sender's label; a
/// proved relay before Send reads as the extension's `reviewMultisigStrk20Relay`.
enum MultisigStrk20CardText {
    private static let feltDigits = 64

    /// "Privacy pool · compile_actions", or "· apply_actions" for a proved relay (offer Send).
    static func title(_ card: Strk20CallSetReview) -> String {
        card.offer == .send ? MultisigSetupCopy.reviewStrk20RelayTitle : MultisigSetupCopy.reviewStrk20Title
    }

    /// A relayed send or unshield's fee as the card shows it: the fee withdrawal the CallSet also
    /// signs ("Withdraw 6 STRK to 0x…", as the extension decodes it from the calls), or "Relay fee
    /// 6 STRK" on a proved relay. Nil without fee facts or for a token `tokens` does not track.
    static func fee(_ card: Strk20CallSetReview, tokens: [TokenConfig]) -> String? {
        guard let value = amount(card.feeAmount, token: card.feeTokenAddress, tokens: tokens),
              let recipient = card.feeRecipient else { return nil }
        if card.offer == .send { return MultisigTxText.fill(MultisigSetupCopy.reviewStrk20RelayFee, ["value": value]) }
        let values = ["value": value, "recipient": padded(recipient)]
        return MultisigTxText.fill(MultisigSetupCopy.reviewStrk20Withdraw, values)
    }

    /// The generated `reviewStrk20*` lines with their placeholders filled: account, network,
    /// `action`, its `change`, then a relay's `fee`.
    static func lines(
        _ card: Strk20CallSetReview, network: NetworkInfo, tokens: [TokenConfig], address: String
    ) -> [String] {
        let fill = MultisigTxText.fill
        let fee = MultisigStrk20Actions.relayed(card.kind) ? fee(card, tokens: tokens) : nil
        return [
            fill(MultisigSetupCopy.reviewStrk20Account, ["account": padded(address)]),
            fill(MultisigSetupCopy.reviewStrk20Network, ["network": network.name]),
            action(card, tokens: tokens, address: address)
        ].compactMap(\.self) + (change(card, tokens: tokens) + [fee]).compactMap(\.self)
    }

    /// One "Keep {value} in this multisig" per note the CallSet returns to the multisig, in the
    /// core's order; nil for one that does not decode (a token this wallet does not track).
    static func change(_ card: Strk20CallSetReview, tokens: [TokenConfig]) -> [String?] {
        card.change.map { note in
            amount(note.amount, token: note.tokenAddress, tokens: tokens)
                .map { MultisigTxText.fill(MultisigSetupCopy.reviewStrk20Keep, ["value": $0]) }
        }
    }

    /// The action line; nil when its token or recipient does not decode, as the extension refuses it.
    static func action(_ card: Strk20CallSetReview, tokens: [TokenConfig], address: String) -> String? {
        let value = amount(card.amount, token: card.tokenAddress, tokens: tokens)
        // The proved relay's review names any send's recipient (`reviewMultisigStrk20Relay`).
        let toSelf = card.recipient.map { same($0, address) && !(card.kind == .transfer && card.offer == .send) }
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

    /// `1.5 STRK` in the token's own decimals; nil for a token `tokens` does not track.
    private static func amount(_ raw: String?, token address: String?, tokens: [TokenConfig]) -> String? {
        guard let raw, let token = Self.token(address, in: tokens),
              let text = try? formatTokenAmount(raw: raw, decimals: token.decimals, maxFraction: token.decimals)
        else { return nil }
        return "\(text) \(token.symbol)"
    }

    /// The tracked token at `address`: what a card's amount and its review again are read in.
    static func token(_ address: String?, in tokens: [TokenConfig]) -> TokenConfig? {
        address.flatMap { address in tokens.first { same($0.address, address) } }
    }

    /// `addressText`: the felt at its full 64-digit width.
    static func padded(_ felt: String) -> String {
        let digits = felt.lowercased().dropFirst(felt.hasPrefix("0x") ? "0x".count : 0)
        return "0x" + String(repeating: "0", count: max(0, feltDigits - digits.count)) + digits
    }

    static func same(_ lhs: String, _ rhs: String) -> Bool { padded(lhs) == padded(rhs) }
}
