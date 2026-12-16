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
                DappCopy.strk20ShadowAnonymizer.replacingOccurrences(of: "{address}", with: anonymizer)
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
            // A shadow invoke says who can move what its calls leave behind (Sweep, in Settings).
            let control = shadow == nil ? [] : [DappCopy.strk20ShadowControl]
            return Strk20CardCopy(
                title: DappCopy.strk20InvokeTitle,
                action: DappCopy.strk20Approve,
                address: address,
                lines: (actions.isEmpty ? [DappCopy.strk20Outcome] : actions) + control,
                hint: nil,
                constraints: DappCopy.strk20Constraints
            )

        default:
            return nil
        }
    }
}
