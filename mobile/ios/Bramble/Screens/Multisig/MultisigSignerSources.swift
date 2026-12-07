import BrambleCore
import Foundation

/// The create flow's choices, as `multisig-deploy-view.ts` makes them: which keys may be added as
/// co-signers, which local accounts may deploy, where a flow resumes, and how much STRK the
/// predicted address must hold. Pure, so the unit suite pins each rule.
enum MultisigSignerSources {
    /// `signerKeySources`: every local account on the network (Braavos and Ledger included,
    /// labelled "<family> account", with " · Ledger" for a device account), then address-book
    /// entries that carry a public key, then any saved-setup key not already listed. The first
    /// source of a key wins.
    static func participants(
        accounts: [AccountRecord],
        contacts: [Contact],
        deploymentKeys: [String] = []
    ) -> [MultisigParticipant] {
        let local = accounts.map { account in
            MultisigParticipant(
                publicKeyX: account.publicKey,
                label: account.displayName,
                source: MultisigSetupCopy.participantFamilyAccount
                    .replacingOccurrences(of: "{family}", with: familyLabel(account)),
                address: account.address
            )
        }
        let saved = contacts.compactMap { contact in
            contact.publicKeyX.map { key in
                MultisigParticipant(
                    publicKeyX: key,
                    label: contact.label,
                    source: MultisigSetupCopy.participantSavedContact,
                    address: contact.address
                )
            }
        }
        let setup = deploymentKeys.map(setupParticipant)
        var seen = Set<String>()
        return (local + saved + setup).filter { !$0.publicKeyX.isEmpty && seen.insert($0.publicKeyX).inserted }
    }

    /// A saved-setup key no local account or contact names: "Signer 0x1234…abcd".
    static func setupParticipant(_ key: String) -> MultisigParticipant {
        MultisigParticipant(
            publicKeyX: key,
            label: MultisigSetupCopy.participantSignerLabel.replacingOccurrences(of: "{key}", with: shortAddress(key)),
            source: MultisigSetupCopy.participantDeploymentSetup
        )
    }

    /// `accountFamilyName`, with " · Ledger" for a device account: "Ready · Ledger".
    static func familyLabel(_ account: AccountRecord) -> String {
        accountFamilyName(family: account.family) + (account.ledger ? " · Ledger" : "")
    }

    /// The local accounts that may sign and pay for deployment: those whose key is in the signer
    /// set. The extension also offers Braavos here, but wallet-core v0.12.0's
    /// `save_multisig_setup` only accepts a non-Braavos deployer (`local_public_keys`), so mobile
    /// leaves Braavos out rather than offer a choice the core refuses.
    static func deployers(accounts: [AccountRecord], signerKeys: [String]) -> [AccountRecord] {
        // ponytail: Braavos stays out until the wallet-core pin moves past v0.12.0; the fix is on
        // wallet-core branch `parity/multisig-extension-match`. Drop `.braavos` here then.
        accounts.filter { $0.family != .braavos && signerKeys.contains($0.publicKey) }
    }

    /// `signerCountText`: "1 signer", "2 signers".
    static func signerCount(_ count: Int) -> String {
        (count == 1 ? MultisigSetupCopy.deploySignerCountOne : MultisigSetupCopy.deploySignerCountMany)
            .replacingOccurrences(of: "{count}", with: String(count))
    }

    /// Where a flow opens: Approval for a saved, undeployed setup (`initialStage`), else Participants.
    static func resumesAtApproval(_ record: MultisigRecord?) -> Bool {
        record?.deployment != nil
    }

    /// STRK's decimals, and the six of them Fund prints (`formatFri`).
    private static let strkDecimals: UInt8 = 18
    private static let shownDecimals: UInt8 = 6
    /// FRI at the precision Fund prints; a figure the user must hold rounds up to it.
    private static let shownStep = Decimal(sign: .plus, exponent: Int(strkDecimals - shownDecimals), significand: 1)

    /// `deploymentFundingMinimum`: the reviewed fee rounded up to the precision Fund prints, in
    /// base units; nil when the fee is not a readable FRI amount.
    static func fundingMinimum(_ fee: FeeAmount) -> Decimal? {
        guard fee.unit == .fri, let raw = Decimal(string: fee.maxSpend), raw >= 0 else { return nil }
        var steps = raw / shownStep
        var rounded = Decimal()
        NSDecimalRound(&rounded, &steps, 0, .up)
        return rounded * shownStep
    }

    /// The funding minimum as Send's amount text ("0.000124"), exact since it is already rounded to
    /// the digits shown; nil when the fee is not a readable FRI amount.
    static func fundingAmount(_ fee: FeeAmount) -> String? {
        fundingMinimum(fee).flatMap { minimum in
            try? formatTokenAmount(raw: "\(minimum)", decimals: strkDecimals, maxFraction: shownDecimals)
        }
    }

    /// `deploymentFundingMinimumText`: "0.000124 STRK", or the fee's own text when it is not FRI.
    static func fundingMinimumText(_ fee: FeeAmount) -> String {
        fundingAmount(fee).map { "\($0) STRK" } ?? fee.display
    }

    /// Whether `balance` (STRK base units) covers the funding minimum, so Deploy can follow Fund.
    static func funded(balance: String?, fee: FeeAmount) -> Bool {
        guard let balance, let held = Decimal(string: balance), let minimum = fundingMinimum(fee) else { return false }
        return held >= minimum
    }
}

/// "Fund from" (`fundingAccounts` in `multisig-deploy-view.ts`; Android `MultisigFunding`).
enum MultisigFunding {
    /// `fundingAccounts`: the local accounts that may fund, Braavos left out as the extension does
    /// (whether this wallet can sign for one is only known from a live read at submission).
    static func fundingSources(_ accounts: [AccountRecord]) -> [AccountRecord] {
        accounts.filter { $0.family != .braavos }
    }

    /// The account first selected under "Fund from": the active one when it may fund, else the first.
    static func defaultFundingSource(_ sources: [AccountRecord], active: String?) -> String? {
        sources.first { $0.id == active }?.id ?? sources.first?.id
    }

    /// A "Fund from" option: "Main · Ready · Ledger".
    static func fundingLabel(_ account: AccountRecord) -> String {
        "\(account.displayName) · \(MultisigSignerSources.familyLabel(account))"
    }
}
