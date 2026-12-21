import BrambleCore

/// What a STRK20 site card says (wallet-core v0.20.0), in the extension's words
/// (`approval-cards.ts`), twin of Android's `DappStrk20Cards.kt`: the title, the approve action,
/// the summary lines (the core's reviewed values filled into the extension's `strk20Review.*`
/// sentences, or for a private invoke the core's exact action lines), the consequence hint and the
/// fee constraints.
struct Strk20CardCopy: Equatable {
    let title: String
    let action: String
    /// The account the core reviewed the request for (the extension's approval context row).
    let address: String
    let lines: [String]
    let hint: String?
    let constraints: String
}

enum DappStrk20Cards {
    /// The line on the core's close-only notice for `kind` (the extension's `strk20UnavailableCard`):
    /// the core holds a shadow request it can tell will fail on this card, and Close answers the site.
    static func noticeLine(_ kind: Strk20NoticeKind) -> String {
        switch kind {
        case .noAnonymizer:
            DappCopy.strk20ServicesUnavailableNotice

        case .recordLimit:
            DappCopy.strk20RecordLimitNotice
        }
    }

    /// The network a STRK20 card was reviewed on; nil for any other card.
    static func network(_ kind: DappCard) -> NetworkId? {
        switch kind {
        case let .strk20Register(_, _, network):
            network

        case let .strk20Balances(_, _, network, _):
            network

        case let .strk20ShadowCommitment(_, _, network, _, _, _):
            network

        case let .strk20Invoke(_, _, network, _, _, _):
            network

        default:
            nil
        }
    }

    /// Whether a STRK20 card is declined on arrival because it needs a write `writes` does not
    /// offer: a registration needs `canRegister`, a private invoke `canSendPrivately` (its relay
    /// spends the private balance). A disclosure and a shadow commitment write nothing on chain.
    static func needsAbsentWrite(_ kind: DappCard, writes: PrivacyCapabilities) -> Bool {
        switch kind {
        case .strk20Register:
            !writes.canRegister

        case .strk20Invoke:
            !writes.canSendPrivately

        default:
            false
        }
    }

    /// The copy `kind`'s card shows for a request from `origin`; nil for a card that is not STRK20.
    static func copy(_ kind: DappCard, origin: String) -> Strk20CardCopy? {
        switch kind {
        case let .strk20Register(_, address, _):
            return Strk20CardCopy(
                title: DappCopy.strk20RegisterTitle,
                action: DappCopy.strk20RegisterAction,
                address: address,
                lines: [],
                hint: DappCopy.strk20RegisterHint,
                constraints: DappCopy.strk20DisclosureConstraints
            )

        case let .strk20Balances(_, address, _, tokens):
            let count = String(tokens.count)
            let summary = switch tokens.count {
            case 0:
                DappCopy.strk20BalancesAll

            case 1:
                DappCopy.strk20BalancesOne.replacingOccurrences(of: "{count}", with: count)

            default:
                DappCopy.strk20BalancesMany.replacingOccurrences(of: "{count}", with: count)
            }
            let listed = tokens.map { DappCopy.strk20BalancesToken.replacingOccurrences(of: "{token}", with: $0) }
            return Strk20CardCopy(
                title: DappCopy.strk20BalancesTitle,
                action: DappCopy.strk20BalancesAction,
                address: address,
                lines: [summary] + listed,
                hint: tokens.isEmpty ? DappCopy.strk20BalancesHintAll : DappCopy.strk20BalancesHintListed,
                constraints: DappCopy.strk20DisclosureConstraints
            )

        case let .strk20ShadowCommitment(_, address, _, label, nonce, anonymizer):
            let lines = [
                DappCopy.strk20ShadowCommitment.replacingOccurrences(of: "{origin}", with: origin),
                DappCopy.strk20ShadowLabel.replacingOccurrences(of: "{label}", with: label),
                nonce.map { DappCopy.strk20ShadowNonce.replacingOccurrences(of: "{nonce}", with: $0) },
                anonymizerLine(anonymizer)
            ].compactMap(\.self)
            return Strk20CardCopy(
                title: DappCopy.strk20ShadowTitle,
                action: DappCopy.strk20ShadowAction,
                address: address,
                lines: lines,
                hint: DappCopy.strk20ShadowHint,
                constraints: DappCopy.strk20DisclosureConstraints
            )

        case let .strk20Invoke(_, address, _, actions, _, shadow):
            return Strk20CardCopy(
                title: DappCopy.strk20InvokeTitle,
                action: DappCopy.strk20Approve,
                address: address,
                lines: (actions.isEmpty ? [DappCopy.strk20Outcome] : actions) + (shadow.map(shadowLines) ?? []),
                hint: nil,
                constraints: DappCopy.strk20Constraints
            )

        default:
            return nil
        }
    }

    /// A shadow invoke's facts in the extension's `shadowInvokeSummaries` words, from the core's
    /// structured review (never site text): what runs through which shadow account for whom, the
    /// anonymizer, what settles and for whom (under `all`, that another recipient takes the whole
    /// balance), and who can move what the calls leave behind (Sweep, in Settings).
    static func shadowLines(_ review: Strk20ShadowInvokeReview) -> [String] {
        let runs = (review.calls.count == 1 ? DappCopy.strk20ShadowRunsOne : DappCopy.strk20ShadowRunsMany)
            .replacingOccurrences(of: "{count}", with: String(review.calls.count))
            .replacingOccurrences(of: "{nonce}", with: String(review.nonce))
            .replacingOccurrences(of: "{origin}", with: review.origin)
        let settles = review.settlements.isEmpty ? [DappCopy.strk20ShadowSettlesNothing]
            : review.settlements.flatMap { settlement in
                let tokens = settlement.tokens.map { $0.symbol ?? shortAddress($0.address) }
                    .joined(separator: ", ")
                if settlement.own {
                    return [DappCopy.strk20ShadowSettles.replacingOccurrences(of: "{tokens}", with: tokens)]
                }
                let named = { (template: String) in
                    template.replacingOccurrences(of: "{tokens}", with: tokens)
                        .replacingOccurrences(of: "{recipient}", with: shortAddress(settlement.recipient))
                }
                let all = review.collect == .all ? [named(DappCopy.strk20ShadowCollectsAllTo)] : []
                return [named(DappCopy.strk20ShadowSettlesTo)] + all
            }
        return [runs, anonymizerLine(review.anonymizer)] + settles + [DappCopy.strk20ShadowControl]
    }

    /// The anonymizer line, its address at full width as the extension's `addressText` writes it.
    static func anonymizerLine(_ address: String) -> String {
        DappCopy.strk20ShadowAnonymizer.replacingOccurrences(
            of: "{address}", with: MultisigStrk20CardText.padded(address)
        )
    }
}
