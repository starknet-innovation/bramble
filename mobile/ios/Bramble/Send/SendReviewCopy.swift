import BrambleCore

/// What Send's confirm face reads, in the extension's order and words (`transfer-review-markup.ts`
/// `reviewSummaryHtml` / `reviewRisksHtml`, `review-render.ts` `reviewFeeSection`): the From / To /
/// Amount facts, the Cost box, and the risks, which are shown only when there is something to say.
/// Pure: every figure is the core's review; this only picks the lines.
enum SendReviewCopy {
    /// One `.send-review-facts` row: its label, the value in strong, the line under it.
    struct Fact: Equatable {
        enum Kind: Equatable { case sender, recipient, amount }

        let kind: Kind
        let label: String
        let value: String
        let detail: String
        /// The full value the row's copy control copies; nil when the row has none.
        let copy: String?
        /// The disclosure that reveals the full address in place (`fullAddressReveal`), so the
        /// reviewer can check it against the source they were given; nil for the amount.
        let reveal: Reveal?
        /// Where a name-resolved recipient came from (`.send-review-source`); the detail is then
        /// the full address, since the name alone does not carry what the reader must check.
        var source: String?
    }

    /// `.send-review-source` under a recipient resolved from a Starknet name.
    static let resolvedSource = "Resolved from Starknet ID"
    /// `NEW_RECIPIENT_WARNING`: a name resolved to an address no listed row has.
    static let newRecipientWarning = "New recipient. Check the full address before you send."

    /// `details.address-reveal`: its summary line and the full address it opens to.
    struct Reveal: Equatable {
        let label: String
        let address: String
    }

    /// The Cost box (`reviewFeeSection`): the fee lines, total first, or the failed estimate with
    /// its retry, and the shortfall warning when the STRK balance falls short.
    struct Cost: Equatable {
        let lines: [String]
        /// `feeFailed` / `feesFailed`, or the network-rejection sentence: shown with the Retry fee
        /// estimate control.
        let failure: String?
        let shortfall: Bool

        /// Everything the box reads, heading first, as the extension renders it.
        var texts: [String] {
            [SendCopy.cost] + lines + (failure.map { [$0, SendCopy.retryFee] } ?? [])
                + (shortfall ? [SendCopy.shortfall] : [])
        }
    }

    /// Base units per STRK (`FRI`), and the fraction digits `formatFri` keeps.
    private static let friDecimals: UInt8 = 18
    private static let friFractionDigits: UInt8 = 6

    /// Who it leaves, who it reaches, how much. The recipient reads under the name of the row it
    /// was picked from, else as its truncated address, with a control that copies it in full. One
    /// resolved from a Starknet name shows the full address and where it came from instead.
    static func facts(
        sender: (name: String, address: String),
        recipient: (label: String?, address: String),
        amount: String,
        symbol: String,
        resolvedFromName: Bool = false
    ) -> [Fact] {
        let senderShort = shortAddress(sender.address)
        let recipientShort = shortAddress(recipient.address)
        let toFact = Fact(
            kind: .recipient,
            label: SendCopy.toRowLabel,
            value: recipient.label ?? recipientShort,
            detail: resolvedFromName ? recipient.address : recipientShort,
            copy: recipient.address,
            reveal: resolvedFromName || recipient.address.isEmpty
                ? nil : Reveal(label: SendCopy.showFullRecipient, address: recipient.address),
            source: resolvedFromName ? resolvedSource : nil
        )
        return [
            Fact(
                kind: .sender,
                label: SendCopy.fromRowLabel,
                value: sender.name.isEmpty ? senderShort : sender.name,
                detail: senderShort,
                copy: nil,
                reveal: sender.address.isEmpty ? nil : Reveal(label: SendCopy.showFullSender, address: sender.address)
            ),
            toFact,
            // Mobile has no fiat estimate in Send, so the amount always says so.
            Fact(
                kind: .amount,
                label: SendCopy.amountRowLabel,
                value: "\(amount) \(symbol)",
                detail: SendCopy.fiatUnavailable,
                copy: nil,
                reveal: nil
            )
        ]
    }

    /// A gasless offer's control (`cost.fee.payUpTo`): "Pay up to 1.25 USDC". The amount is the
    /// core's own formatting of the most the execution may take (`display`, "<amount> <label>").
    static func payUpTo(_ offer: GaslessOffer) -> String {
        let suffix = " " + offer.label
        let amount = offer.display.hasSuffix(suffix) ? String(offer.display.dropLast(suffix.count)) : offer.display
        return SendCopy.payUpTo
            .replacingOccurrences(of: "{amount}", with: amount)
            .replacingOccurrences(of: "{token}", with: offer.label)
    }

    /// The first matching fee state. A first send also deploys the account, and the user pays for
    /// both: one combined figure leads and the deployment's share is named under it. A total that
    /// cannot be formed (unlike units) fails closed, as the extension's does. A fee the node refused
    /// (`feeRejection`, audit A12) reads as the core's network-rejection sentence instead.
    static func cost(_ review: TransferReview) -> Cost {
        let short = review.affordability == .insufficient
        let rejection = review.feeRejection.map { networkRejectionMessage(reason: $0) }
        if review.requiresDeployment {
            guard let fee = review.fee, let deployment = review.deploymentFee,
                  let total = total(fee, deployment) else {
                return Cost(lines: [], failure: rejection ?? SendCopy.feesFailed, shortfall: false)
            }
            let share = SendCopy.deploymentSharePrefix + deployment.display + SendCopy.deploymentShareSuffix
            return Cost(lines: [SendCopy.feePrefix + total, share], failure: nil, shortfall: short)
        }
        guard let fee = review.fee else {
            return Cost(lines: [], failure: rejection ?? SendCopy.feeFailed, shortfall: false)
        }
        return Cost(lines: [SendCopy.feePrefix + fee.display], failure: nil, shortfall: short)
    }

    /// `reviewRisksHtml`: the note that a name-resolved recipient is new, the risk flags, then the
    /// note that a first send also deploys the account. Empty when there is nothing to warn about,
    /// and then no panel is shown.
    static func risks(_ review: TransferReview, newResolvedRecipient: Bool = false) -> [String] {
        let flags = review.flags.map { flag in
            switch flag {
            case .selfTransfer:
                SendCopy.selfTransfer

            case .tokenContractRecipient:
                SendCopy.tokenContractRecipient

            case .addressPoisoning:
                SendCopy.poisonedRecipient
            }
        }
        return (newResolvedRecipient ? [newRecipientWarning] : []) + flags
            + (review.requiresDeployment ? [SendCopy.deployNote] : [])
    }

    /// `sumFeeEstimates` then `formatFeeEstimate`: like units only; FRI reads as STRK.
    static func total(_ fee: FeeAmount, _ deployment: FeeAmount) -> String? {
        guard fee.unit == deployment.unit, let sum = addDecimal(fee.maxSpend, deployment.maxSpend) else {
            return nil
        }
        switch fee.unit {
        case .fri:
            return (try? formatTokenAmount(raw: sum, decimals: friDecimals, maxFraction: friFractionDigits))
                .map { "\($0) STRK" }

        case .wei:
            return "\(sum) WEI"
        }
    }

    /// The sum of two base-10 integer strings, digit by digit (base units exceed `UInt64`); nil
    /// when either is not a plain decimal.
    static func addDecimal(_ left: String, _ right: String) -> String? {
        guard !left.isEmpty, !right.isEmpty, (left + right).allSatisfy(\.isASCII) else { return nil }
        let lhs = left.reversed().compactMap(\.wholeNumberValue)
        let rhs = right.reversed().compactMap(\.wholeNumberValue)
        guard lhs.count == left.count, rhs.count == right.count else { return nil }
        var digits: [Int] = []
        var carry = 0
        for index in 0..<max(lhs.count, rhs.count) {
            let sum = (index < lhs.count ? lhs[index] : 0) + (index < rhs.count ? rhs[index] : 0) + carry
            digits.append(sum % DecimalBase.radix)
            carry = sum / DecimalBase.radix
        }
        if carry > 0 { digits.append(carry) }
        let text = digits.reversed().map(String.init).joined().drop { $0 == "0" }
        return text.isEmpty ? "0" : String(text)
    }

    private enum DecimalBase {
        static let radix = 10
    }
}
