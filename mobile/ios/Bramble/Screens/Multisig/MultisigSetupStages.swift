import BrambleCore
import SwiftUI

/// `deploymentFundingStage`: the saved counterfactual address to fund, as a QR and a copyable
/// line, with the quoted minimum it must hold ("Send at least …"). "Fund from this wallet" opens
/// Send from a chosen local account on that minimum (`bindDeploymentFunding`); "Check funding"
/// reads the balance (quoting again if no fee is in hand) and moves on to Deploy once the address
/// holds it.
struct MultisigFundStage: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.showActivity) private var showActivity
    let record: MultisigRecord?
    let deploy: DeployFlowModel?
    let next: () -> Void
    @State private var balance: String?
    @State private var checking = false
    /// The "Fund from" choice; nil is `defaultFundingSource`.
    @State private var source: String?
    @State private var funding: SendFlowModel?
    @State private var opening = false

    /// Fraction digits shown for the funding balance.
    private static let balanceFractionDigits: UInt8 = 4

    var body: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            HStack {
                Text(MultisigSetupCopy.fundTitle).brambleText(
                    BrambleTypeScale.title.sized(BrambleMetrics.H2.size),
                    weight: BrambleMetrics.H2.weight,
                    tracking: BrambleMetrics.H2.tracking
                )
                Spacer()
                Text("STRK").brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
                    .padding(.horizontal, BrambleSpace.sm)
                    .frame(height: BrambleSize.pill)
                    .background(skin.elevated, in: Capsule())
                    .accessibilityLabel("STRK")
            }
            if let fee = deploy?.fee {
                Text(MultisigSetupCopy.fundSendAtLeast.replacingOccurrences(
                    of: "{minimum}",
                    with: MultisigSignerSources.fundingMinimumText(fee)
                ))
                .brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            } else {
                MultisigDeployStatus(deploy: deploy)
            }
            if let address = record?.address {
                QRCard(text: address, label: MultisigSetupCopy.fundQrLabel).frame(maxWidth: .infinity)
                HStack {
                    Text(shortAddress(address)).brambleText(BrambleTypeScale.body, mono: true)
                    Spacer()
                    CopyButton(value: address, label: MultisigSetupCopy.fundCopyAddress)
                }
                localFunding(address)
                PillButton(MultisigSetupCopy.fundCheck, kind: .secondary, busy: checking) { check(address) }
                StatusLine(text: balance)
            }
        }
        // Back from Send checks funding again, as the extension's `takeFundingReturn` does.
        .sheet(isPresented: Binding(get: { funding != nil }, set: { if !$0 { funding = nil } }), onDismiss: recheck) {
            // The receipt's "Deploy Multisignature Account" and closing Send return here; "View
            // activity" leaves the flow for Activity (`bindTransferExits`). A Ledger source signs
            // on top of this sheet, as Staking's does.
            SkinProvider {
                if let funding {
                    SendFlowView(prepared: funding) {
                        self.funding = nil
                        showActivity()
                    }
                }
                // A Ledger account may fund: its device prompt presents from this sheet's own
                // content, as every other sheet that hosts a signing flow does.
                .ledgerSigning()
                .environment(store)
            }
            .ledgerSigning()
            .environment(store)
        }
    }

    /// The extension's local funding controls: "Fund from" over `fundingSources`, then "Fund from
    /// this wallet".
    @ViewBuilder
    private func localFunding(_ address: String) -> some View {
        let sources = MultisigFunding.fundingSources(store.records)
        let selected = source.flatMap { id in sources.first { $0.id == id }?.id }
            ?? MultisigFunding.defaultFundingSource(sources, active: store.activeRecord?.id)
        Text(MultisigSetupCopy.fundFrom)
            .brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
            .foregroundStyle(skin.muted)
        MenuGroup {
            ForEach(sources, id: \.id) { account in
                MenuRow(
                    icon: nil,
                    title: MultisigFunding.fundingLabel(account),
                    selected: account.id == selected,
                    chevron: false
                ) { source = account.id }
            }
        }
        PillButton(MultisigSetupCopy.fundFromWallet, icon: .send, busy: opening) { fund(address, from: selected) }
            .disabled(selected == nil || strkToken == nil)
    }

    private var strkToken: TokenInfo? { store.networkInfo.tokens.first { $0.symbol == "STRK" } }

    /// Opens Send from `sourceId` to the multisig on STRK and the funding minimum, as the side panel's
    /// `openFunding`; Send still reviews it and asks to confirm.
    private func fund(_ address: String, from sourceId: String?) {
        guard let sourceId, strkToken != nil else {
            store.toast = MultisigSetupCopy.fundNoLocalAccount
            return
        }
        opening = true
        Task {
            defer { opening = false }
            let label = record?.name ?? MultisigSetupCopy.reviewDeployNewMultisig
            let amount = deploy?.fee.flatMap(MultisigSignerSources.fundingAmount)
            guard let model = await store.makeFundingModel(
                sourceId: sourceId,
                recipient: address,
                label: label,
                amount: amount
            ) else {
                store.toast = MultisigSetupCopy.fundOpenFailed
                return
            }
            funding = model
        }
    }

    private func recheck() {
        if let address = record?.address { check(address) }
    }

    private func check(_ address: String) {
        checking = true
        Task {
            defer { checking = false }
            if let deploy, deploy.fee == nil { await deploy.quote() }
            guard let strk = strkToken,
                  let raw = (try? await store.coordination.balances(of: address))?["STRK"],
                  let amount = try? formatTokenAmount(
                      raw: raw,
                      decimals: strk.decimals,
                      maxFraction: Self.balanceFractionDigits
                  ) else {
                balance = "Balance could not be checked. Try again shortly."
                return
            }
            balance = "Balance: \(amount) STRK"
            if let fee = deploy?.fee, MultisigSignerSources.funded(balance: raw, fee: fee) { next() }
        }
    }
}

/// The deployment plan's progress line: the extension's "Preparing exact deployment fee…" and
/// "Submitting exact reviewed deployment…", else the plan's own failure.
struct MultisigDeployStatus: View {
    let deploy: DeployFlowModel?

    var body: some View {
        switch deploy?.stage {
        case .estimating:
            StatusLine(text: MultisigSetupCopy.deployPreparingFee)

        case .submitting:
            StatusLine(text: MultisigSetupCopy.deploySubmitting)

        case .alreadyDeployed:
            StatusLine(text: MultisigSetupCopy.deployAlreadyDeployed)

        default:
            StatusLine(text: deploy?.status, tone: .danger)
        }
    }
}

/// `deploymentReviewMarkup`: the outcome, the frozen setup (address, threshold, signers, salt),
/// what cannot change afterwards, and the quoted fee; Deploy submits under that quote through
/// the core's plan, then `deploymentSubmittedMarkup` (submitted, not confirmed).
struct MultisigDeployStage: View {
    @Environment(\.skin) private var skin
    @Environment(\.openCoordinationFlow) private var open
    let record: MultisigRecord?
    let deploy: DeployFlowModel?

    private static let reviewRowMinHeight: CGFloat = 44

    var body: some View {
        if let deploy, deploy.stage == .submitted || deploy.stage == .confirmed {
            SendOutcomeLayout(
                icon: .check,
                tint: skin.positive,
                kicker: MultisigSetupCopy.deployedSubmitted,
                title: MultisigSetupCopy.deployedInProgress,
                message: MultisigSetupCopy.deployedSaved,
                hash: deploy.hash,
                hashLabel: MultisigSetupCopy.deployedTransaction,
                explorerURL: deploy.explorerURL
            ) {
                if let record {
                    PillButton(MultisigSetupCopy.deployedOpen) { open(.sharedAccount(id: record.id)) }
                }
            }
        } else {
            review
        }
    }

    private var review: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            if let deployment = record?.deployment {
                Text(MultisigSetupCopy.reviewDeployOutcome
                    .replacingOccurrences(of: "{threshold}", with: String(deployment.config.threshold))
                    .replacingOccurrences(of: "{total}", with: String(deployment.config.signerPublicKeys.count)))
                    .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                MenuGroup {
                    reviewRow(MultisigSetupCopy.reviewDeployPredicted, shortAddress(deployment.address))
                    reviewRow(
                        MultisigSetupCopy.reviewDeployThreshold,
                        "\(deployment.config.threshold) of \(deployment.config.signerPublicKeys.count)"
                    )
                    ForEach(Array(deployment.config.signerPublicKeys.enumerated()), id: \.offset) { index, key in
                        reviewRow("Signer \(index + 1)", shortAddress(key))
                    }
                    reviewRow(MultisigSetupCopy.reviewDeploySalt, deployment.salt)
                }
                Text(MultisigSetupCopy.reviewDeployConsequence)
                    .brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
            if let fee = deploy?.fee {
                Text(MultisigSetupCopy.reviewDeployMaxFee.replacingOccurrences(of: "{fee}", with: fee.display))
                    .brambleText(BrambleTypeScale.body)
            }
            PillButton(
                MultisigSetupCopy.reviewDeployDeploy,
                busy: deploy?.stage == .estimating || deploy?.stage == .submitting
            ) {
                Task { await deploy?.deploy() }
            }
            .disabled(deploy == nil || deploy?.stage == .alreadyDeployed)
            MultisigDeployStatus(deploy: deploy)
        }
    }

    private func reviewRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).brambleText(BrambleTypeScale.body).foregroundStyle(skin.muted)
            Spacer()
            Text(value).brambleText(BrambleTypeScale.body, mono: true).foregroundStyle(skin.text)
        }
        .padding(BrambleMetrics.MenuRow.padding)
        .frame(minHeight: Self.reviewRowMinHeight)
        .accessibilityElement(children: .combine)
    }
}
