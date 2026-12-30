import BrambleCore
import SwiftUI

/// `multisig-deploy` (`journeys/multisig/multisig-deploy-view.ts`): Participants, Approval, Fund,
/// Deploy. Leaving Approval saves the undeployed setup (its commitment re-derives to the address)
/// and quotes its DEPLOY_ACCOUNT through the core's plan (`prepareMultisigDeployment`), so the flow
/// can be closed and resumed. Fund names the quoted minimum; Deploy follows once the address holds
/// it, and submits under that quote.
struct CreateMultisigView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.dismiss) private var dismiss
    let resumeId: String?

    @State private var stage = 0
    @State private var name = ""
    @State private var participants: [MultisigParticipant] = []
    @State private var threshold = "1"
    @State private var deployer: String?
    @State private var salt = "0x0"
    @State private var picking = false
    @State private var saved: MultisigRecord?
    @State private var deploy: DeployFlowModel?
    @State private var classAvailability = ClassAvailability.checking
    @State private var result: String?
    @State private var busy = false
    @State private var loaded = false
    @State private var advancedOpen = false

    static let steps = [
        MultisigSetupCopy.stepParticipants,
        MultisigSetupCopy.stepApproval,
        MultisigSetupCopy.stepFund,
        MultisigSetupCopy.stepDeploy
    ]

    /// Indexes into `steps` for each stage of the flow.
    private enum Stage {
        static let participants = 0
        static let approval = 1
        static let fund = 2
        static let deploy = 3
    }

    private enum Layout {
        static let signerTextSpacing: CGFloat = 2
    }

    /// Whether the pinned Ready Multisig class is declared on the active network.
    private enum ClassAvailability: Equatable {
        /// The chain read has not finished yet.
        case checking
        /// The chain read failed, so availability is unknown.
        case unverified
        case declared
        case undeclared
    }

    private var coordination: CoordinationStore { store.coordination }
    /// This wallet's accounts that may deploy: in the signer set, and not Braavos (see `deployers`).
    private var localSigners: [AccountRecord] {
        MultisigSignerSources.deployers(accounts: store.records, signerKeys: participants.map(\.publicKeyX))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
                if picking {
                    ParticipantPickerView(
                        known: knownParticipants(),
                        select: add,
                        unselect: { refused in participants.removeAll { $0.publicKeyX == refused.publicKeyX } },
                        close: { picking = false }
                    )
                } else {
                    FlowHeader(
                        title: resumeId == nil ? MultisigSetupCopy.listCreate : MultisigSetupCopy.deployCompleteTitle,
                        subtitle: MultisigSetupCopy.addSubtitle,
                        network: store.networkLabel
                    ) { dismiss() }
                    if classAvailability == .undeclared {
                        Text(MultisigSetupCopy.deployClassMissing)
                            .brambleText(BrambleTypeScale.body).foregroundStyle(skin.muted)
                    } else {
                        StepProgress(steps: Self.steps, active: stage)
                        classStatus
                        switch stage {
                        case Stage.participants:
                            participantsStage

                        case Stage.approval:
                            approvalStage

                        case Stage.fund:
                            MultisigFundStage(record: saved, deploy: deploy) { stage = Stage.deploy }

                        default:
                            MultisigDeployStage(record: saved, deploy: deploy)
                        }
                    }
                }
            }
            .padding(BrambleMetrics.Screen.shellPadding)
            .padding(.bottom, BrambleSpace.xl)
        }
        .task { await load() }
        .onDisappear { deploy?.close() }
    }

    @ViewBuilder private var classStatus: some View {
        switch classAvailability {
        case .checking:
            StatusLine(text: MultisigSetupCopy.deployCheckingClass)

        case .unverified:
            StatusLine(text: MultisigSetupCopy.deployClassUnverified, tone: .danger)

        case .declared, .undeclared:
            EmptyView()
        }
    }

    private var participantsStage: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            if resumeId != nil {
                StatusLine(text: MultisigSetupCopy.deployRestored)
            }
            BrambleField(label: MultisigSetupCopy.deployName, placeholder: "", text: $name)
                .onChange(of: name) { _, value in
                    let limit = Int(multisigLimits().nameLength)
                    if value.utf16.count > limit { name = String(value.prefix(limit)) }
                }
            HStack {
                Text(MultisigSetupCopy.deploySignerSet).brambleText(BrambleTypeScale.body, weight: BrambleWeight.bold)
                Spacer()
                Text(MultisigSignerSources.signerCount(participants.count))
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
            MenuGroup { ForEach(participants) { signerRow($0) } }
            PillButton(MultisigSetupCopy.signersAddParticipant, kind: .secondary, icon: .plus) { picking = true }
            PillButton(MultisigSetupCopy.deployContinue) { stage = Stage.approval }
                .disabled(localSigners.isEmpty)
            if localSigners.isEmpty {
                StatusLine(text: MultisigSetupCopy.deployAddLocalSigner)
            }
        }
    }

    private func signerRow(_ participant: MultisigParticipant) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            AccountAvatarView(address: participant.address ?? participant.publicKeyX)
            VStack(alignment: .leading, spacing: Layout.signerTextSpacing) {
                Text(participant.label).brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                Text(participant.sourceLine)
                    .brambleText(BrambleTypeScale.caption)
                    .foregroundStyle(skin.muted)
            }
            Spacer(minLength: 0)
            CopyButton(
                value: participant.publicKeyX,
                label: MultisigSetupCopy.signersCopyKey.replacingOccurrences(of: "{name}", with: participant.label)
            )
            IconButton(
                icon: .x,
                label: MultisigSetupCopy.deployRemove.replacingOccurrences(of: "{name}", with: participant.label),
                tint: skin.muted
            ) {
                participants.removeAll { $0.id == participant.id }
            }
            .disabled(participants.count == 1)
        }
        .padding(.horizontal, BrambleSpace.md)
        .padding(.vertical, BrambleSpace.xs)
    }

    private var approvalStage: some View {
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            if localSigners.isEmpty {
                StatusLine(text: MultisigSetupCopy.deployNoSavedSigner, tone: .danger)
            }
            BrambleField(
                label: MultisigSetupCopy.deployThreshold,
                placeholder: "1",
                text: $threshold,
                hint: MultisigSetupCopy.deployThresholdHint,
                keyboard: .numberPad
            )
            deployerPicker
            Disclosure(
                title: MultisigSetupCopy.deployAdvanced,
                summary: MultisigSetupCopy.deployDefaultSalt,
                isOpen: $advancedOpen
            ) {
                BrambleField(label: MultisigSetupCopy.deploySalt, placeholder: "0x0", text: $salt, mono: true)
            }
            HStack(spacing: BrambleSpace.sm) {
                PillButton("Back", kind: .ghost) { stage = Stage.participants }
                PillButton(MultisigSetupCopy.reviewDeployCheck, busy: busy) { review() }
                    .disabled(classAvailability != .declared || effectiveDeployer == nil)
            }
            StatusLine(text: result, tone: .danger)
        }
    }

    /// The local signer that signs for deployment, as a labelled single-choice list.
    @ViewBuilder private var deployerPicker: some View {
        Text(MultisigSetupCopy.deploySigner)
            .brambleText(BrambleTypeScale.label, weight: BrambleWeight.semibold)
            .foregroundStyle(skin.muted)
        MenuGroup {
            ForEach(localSigners, id: \.id) { account in
                MenuRow(
                    icon: nil,
                    title: account.displayName,
                    value: "\(MultisigSignerSources.familyLabel(account)) · \(account.shortAddress)",
                    selected: account.id == effectiveDeployer,
                    chevron: false
                ) { deployer = account.id }
            }
        }
        Text(MultisigSetupCopy.deploySignerHint)
            .brambleText(BrambleTypeScale.caption)
            .foregroundStyle(skin.muted)
    }

    /// The record id that signs for deployment (never an account index).
    private var effectiveDeployer: String? {
        if let deployer, localSigners.contains(where: { $0.id == deployer }) { return deployer }
        return localSigners.first?.id
    }

    private func knownParticipants() -> [MultisigParticipant] {
        MultisigSignerSources.participants(accounts: store.records, contacts: coordination.contacts)
    }

    private func add(_ participant: MultisigParticipant) -> String? {
        if participants.contains(where: { $0.publicKeyX == participant.publicKeyX }) {
            return MultisigSetupCopy.participantDuplicate
        }
        if participants.count >= Int(multisigLimits().signers) {
            return "Argent multisig threshold or signer count is invalid."
        }
        participants.append(participant)
        return nil
    }

    /// Saves the setup and quotes its deployment, then opens Fund, or Deploy when the address
    /// already holds the quoted minimum.
    private func review() {
        guard let count = UInt32(threshold.trimmingCharacters(in: .whitespaces)),
              (1...UInt32(participants.count)).contains(count) else {
            result = "Enter between 1 and \(participants.count) signatures."
            return
        }
        guard let deployerId = effectiveDeployer else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let record = try await coordination.saveSetup(
                    name: name,
                    signerKeys: participants.map(\.publicKeyX),
                    threshold: count,
                    salt: salt.trimmingCharacters(in: .whitespaces),
                    deployer: deployerId
                )
                saved = record
                result = nil
                deploy?.close()
                let model = store.makeMultisigDeployModel(multisigId: record.id, deployerId: deployerId)
                deploy = model
                await model?.quote()
                let balance = try? await coordination.balances(of: record.address)["STRK"]
                let funded = model?.fee.map { MultisigSignerSources.funded(balance: balance, fee: $0) } ?? false
                stage = funded ? Stage.deploy : Stage.fund
            } catch {
                result = describe(error)
            }
        }
    }

    private func load() async {
        guard !loaded else { return }
        loaded = true
        await coordination.refresh()
        let record = resumeId.flatMap { id in coordination.multisigs.first { $0.id == id } }
        if MultisigSignerSources.resumesAtApproval(record), let record, let deployment = record.deployment {
            let keys = deployment.config.signerPublicKeys
            let known = MultisigSignerSources.participants(
                accounts: store.records,
                contacts: coordination.contacts,
                deploymentKeys: keys
            )
            participants = keys.map { key in
                known.first { $0.publicKeyX == key } ?? MultisigSignerSources.setupParticipant(key)
            }
            name = record.name ?? ""
            threshold = String(deployment.config.threshold)
            salt = deployment.salt
            saved = record
            stage = Stage.approval
        } else if let account = store.activeRecord {
            participants = MultisigSignerSources.participants(accounts: [account], contacts: [])
        }
        // A failed chain read leaves availability unverified.
        switch await coordination.classDeclared() {
        case .declared:
            classAvailability = .declared

        case .undeclared:
            classAvailability = .undeclared

        case .unverified:
            classAvailability = .unverified
        }
    }
}
