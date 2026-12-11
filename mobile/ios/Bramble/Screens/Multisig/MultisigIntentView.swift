import BrambleCore
import SwiftUI

/// One frozen signing intent (`intentCard` in `multisig-views.ts`): the core's summary, each call's
/// summary, the risk panel, its cost, the exact identity and calls, and the one action its state
/// allows. Every refusal is the core's; a stale or already-sent intent is never signed or
/// sent again here, and one whose signers no longer match the chain is neither signed nor sent.
struct MultisigIntentView: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let multisigId: String
    let intentId: String
    @State private var intent: MultisigIntent?
    @State private var loaded = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
                FlowHeader(
                    title: "Reviewed transaction",
                    subtitle: store.coordination.multisigs.first { $0.id == multisigId }.map(multisigDisplayName),
                    network: store.networkLabel
                ) { dismiss() }
                if let intent {
                    IntentCard(intent: intent) { self.intent = $0 }
                } else if loaded {
                    EmptyState(message: MultisigTxText.gone)
                }
            }
            .padding(BrambleMetrics.Screen.shellPadding)
            .padding(.bottom, BrambleSpace.xl)
        }
        .task {
            intent = await store.coordination.intents(of: multisigId).first { $0.id == intentId }
            loaded = true
        }
    }
}

/// The intent's card, reused in place by the composer and the import once they produce one.
struct IntentCard: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.skin) private var skin
    @Environment(\.openCoordinationFlow) private var open
    @Environment(\.dismiss) private var dismiss
    let intent: MultisigIntent
    let changed: (MultisigIntent) -> Void
    @State private var signer: String?
    @State private var busy = false
    @State private var result: String?
    @State private var failed = false
    @State private var technical = false
    /// The core's review, read when the card shows and again whenever the intent changes.
    @State private var review: MultisigIntentReview?
    @State private var reviewed = false
    /// The multisig's stored intents, read with the review, to tell a fee-updated version apart.
    @State private var siblings: [MultisigIntent] = []
    /// A stale intent's fee-updated version already stored (`multisig_fee_replacement`).
    @State private var replacement: MultisigIntent?
    /// "Send anyway": the fee update came back `ResendUnconfirmed` and the next press confirms.
    @State private var resendArmed = false
    /// The first press of "Delete saved transaction"; the second deletes.
    @State private var confirmingDelete = false

    var body: some View {
        let available = store.coordination.availableSigners(for: intent)
        let (action, note) = MultisigTxText.action(
            intent,
            canSign: !available.isEmpty,
            holdsSigner: store.coordination.holdsSigner(for: intent),
            signers: reviewed ? SignerCheck(review) : .reading,
            hasReplacement: replacement != nil,
            isReplacement: MultisigTxText.isFeeReplacement(intent, among: siblings)
        )
        VStack(alignment: .leading, spacing: BrambleMetrics.Screen.gap) {
            summary
            if reviewed, isOpen(intent) {
                SendRisksPanel(messages: MultisigTxText.risks(review))
            }
            Eyebrow(text: MultisigCopy.cardCost)
            facts
                .padding(BrambleSpace.lg)
                .background(skin.panel, in: RoundedRectangle(cornerRadius: BrambleRadius.lg, style: .continuous))
            if let hash = intent.broadcastTransactionHash {
                KeyValueRow(label: MultisigTxText.submittedKicker, value: hash, copyLabel: MultisigTxText.copyHash)
            }
            if let note {
                Text(note).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
            if action == .sign, available.count > 1 {
                Eyebrow(text: MultisigTxText.signerSelect)
                MenuGroup {
                    ForEach(available, id: \.id) { account in
                        MenuRow(icon: .user, title: account.displayName, selected: chosen(available) == account.id) {
                            signer = account.id
                        }
                    }
                }
            }
            controls(action, available: available)
            if intent.state == .collecting, reviewed, SignerCheck(review) == .match {
                SignaturePasteSection(busy: busy) { importSignature($0) }
            }
            StatusLine(text: result, tone: failed ? .danger : .positive)
            Disclosure(title: MultisigTxText.technical, isOpen: $technical) { technicalDetails }
        }
        .task(id: intent) {
            reviewed = false
            // An armed delete belongs to the intent it was pressed on, not the one shown next.
            confirmingDelete = false
            let read = await store.coordination.review(intent)
            let stored = await store.coordination.storedIntents(of: intent.multisigId)
            let updated = intent.state == .stale ? try? await store.coordination.feeReplacement(for: intent) : nil
            // A newer intent cancelled this read; its own task lands instead.
            guard !Task.isCancelled else { return }
            review = read
            siblings = stored
            replacement = updated
            reviewed = true
        }
    }

    /// The label, the core's summary, and each call's summary.
    private var summary: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            if let kicker = MultisigTxText.kicker(intent, among: siblings) {
                Text(kicker).brambleText(BrambleTypeScale.caption, weight: BrambleWeight.semibold)
                    .foregroundStyle(intent.state == .stale ? skin.danger : skin.muted)
            }
            Text(intent.summary).brambleText(BrambleTypeScale.body, weight: BrambleWeight.bold)
            ForEach(Array((review?.calls ?? []).enumerated()), id: \.offset) { _, call in
                Text(call.summary).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            }
        }
        .padding(BrambleSpace.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(skin.panel, in: RoundedRectangle(cornerRadius: BrambleRadius.lg, style: .continuous))
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xs) {
            fact(MultisigTxText.signatures, MultisigTxText.signatureCount(intent))
            if let fee = intent.maxFee { fact(MultisigTxText.maxFee, fee.display) }
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).brambleText(BrambleTypeScale.caption).foregroundStyle(skin.muted)
            Spacer()
            Text(value).brambleText(BrambleTypeScale.caption, weight: BrambleWeight.semibold)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func controls(_ action: IntentAction, available: [AccountRecord]) -> some View {
        switch action {
        case .sign:
            PillButton(MultisigTxText.sign, busy: busy) { sign(chosen(available)) }

        case .submit:
            PillButton(MultisigTxText.submit, busy: busy) { submit() }

        case let .updateFee(label, retry):
            PillButton(resendArmed ? MultisigCopy.actionSendAnyway : label, busy: busy) { updateFee() }
            if retry {
                PillButton(MultisigCopy.actionTryUnchangedFee, kind: .secondary, busy: busy) { submit() }
            }

        case .reviewSigners:
            PillButton(MultisigCopy.actionReviewSigners, kind: .secondary) { open(.signers(id: intent.multisigId)) }

        case .copyPackage, .nothing:
            EmptyView()
        }
        // Only while collecting against a fresh read of the signers, as the extension's card.
        if intent.state == .collecting, reviewed, SignerCheck(review) == .match {
            PillButton(MultisigCopy.actionShareSecurely, kind: .secondary, icon: .send, busy: busy) {
                run { try await store.coordination.share(intent) }
            }
        }
        if [.collecting, .ready].contains(intent.state) {
            CopyButton(
                value: intent.package,
                label: MultisigTxText.copyPackage,
                style: .pill(action == .copyPackage ? .primary : .secondary)
            )
        }
    }

    /// The exact identity and calls, the decoded signer change, then "Delete saved transaction".
    @ViewBuilder private var technicalDetails: some View {
        calls
        if let change = intent.change, let next = intent.nextConfig {
            SignerChangeSection(intent: intent, change: change, next: next, current: currentKeys)
        }
        if intent.state != .submitted {
            PillButton(
                confirmingDelete ? MultisigCopy.intentsConfirmDelete : MultisigCopy.intentsDelete,
                kind: .danger,
                busy: busy
            ) { delete() }
            .accessibilityHint(confirmingDelete ? MultisigCopy.intentsTapAgain : "")
        }
    }

    private var calls: some View {
        VStack(alignment: .leading, spacing: BrambleSpace.sm) {
            KeyValueRow(label: MultisigTxText.hash, value: intent.transactionHash, copyLabel: MultisigTxText.copyHash)
            KeyValueRow(
                label: MultisigCopy.technicalSender,
                value: intent.sender,
                copyLabel: MultisigCopy.technicalCopySender
            )
            if let chainId {
                KeyValueRow(label: MultisigCopy.technicalChainId, value: nil, copyLabel: "", status: chainId)
            }
            if let classHash = snapshotClassHash(intent) {
                KeyValueRow(
                    label: MultisigCopy.technicalClassHash,
                    value: classHash,
                    copyLabel: MultisigCopy.technicalCopyClassHash
                )
            }
            KeyValueRow(label: MultisigTxText.nonce, value: nil, copyLabel: "", status: intent.nonce)
            KeyValueRow(label: MultisigCopy.technicalCalls, value: nil, copyLabel: "", status: "\(intent.calls.count)")
            ForEach(Array(intent.calls.enumerated()), id: \.offset) { index, call in
                VStack(alignment: .leading, spacing: BrambleSpace.xs) {
                    Text("Call \(index + 1) · \(call.entrypoint)")
                        .brambleText(BrambleTypeScale.body, weight: BrambleWeight.semibold)
                    Text("Contract · \(call.contractAddress)").brambleText(BrambleTypeScale.caption, mono: true)
                    Text("Calldata · \(call.calldata.isEmpty ? "none" : call.calldata.joined(separator: " "))")
                        .brambleText(BrambleTypeScale.caption, mono: true)
                }
                .foregroundStyle(skin.text)
                .textSelection(.enabled)
            }
        }
    }

    /// The multisig's chain: the core freezes every intent against its network's verified chain id.
    private var chainId: String? {
        let network = store.coordination.multisigs.first { $0.id == intent.multisigId }?.network
        return supportedNetworks().first { $0.network == network }?.chainId
    }

    /// The multisig's stored signer keys, the configuration the core decodes a change against.
    private var currentKeys: [String] {
        store.coordination.multisigs.first { $0.id == intent.multisigId }?.signerPublicKeys ?? []
    }

    private func chosen(_ available: [AccountRecord]) -> String? {
        signer.flatMap { id in available.first { $0.id == id }?.id } ?? available.first?.id
    }

    private func sign(_ accountId: String?) {
        guard let accountId else { return }
        // A Ledger signer signs on its device, through the sheet every Ledger signature uses.
        if let account = store.coordination.availableSigners(for: intent).first(where: { $0.id == accountId }),
           account.ledger {
            run {
                guard let signed = try await store.coordination.signOnDevice(intent, with: account) else { return nil }
                changed(signed)
                return MultisigTxText.signed(signed)
            }
            return
        }
        run {
            let signed = try await store.coordination.sign(intent, with: accountId)
            changed(signed)
            return MultisigTxText.signed(signed)
        }
    }

    /// "Update network fee" or "Propose again" (`openUpdatedIntent`): opens the new version in this
    /// card, with the extension's notice for whichever was pressed.
    private func updateFee() {
        let confirm = resendArmed, notice = MultisigTxText.updatedNotice(intent)
        run {
            do {
                let next = try await store.coordination.updatedIntent(for: intent, confirmResend: confirm)
                resendArmed = false
                changed(next)
                return notice
            } catch let error as MultisigTxError {
                // Armed only by the resend refusal, as on Android and in the composer.
                resendArmed = error.failure == .resendUnconfirmed
                throw error
            }
        }
    }

    private func importSignature(_ text: String) {
        guard let fragment = SignatureFragment(text) else {
            result = MultisigCopy.intentsInvalidSignature
            failed = true
            return
        }
        run {
            let next = try await store.coordination.importSignature(fragment, into: intent)
            changed(next)
            return MultisigCopy.intentsSignatureImported
        }
    }

    /// `bindDeletes`: the first press asks again; the second deletes and leaves the card.
    private func delete() {
        guard confirmingDelete else {
            confirmingDelete = true
            return
        }
        run {
            try await store.coordination.remove(intent)
            store.notify(MultisigCopy.intentsDeleted)
            dismiss()
            return MultisigCopy.intentsDeleted
        }
    }

    private func submit() {
        run {
            let hash = try await store.coordination.submit(intent)
            await reload()
            return MultisigTxText.submitted(hash)
        }
    }

    private func reload() async {
        let id = intent.id
        if let next = await store.coordination.intents(of: intent.multisigId).first(where: { $0.id == id }) {
            changed(next)
        }
    }

    /// Runs one action; a refusal may have marked the intent stale, so it is reread either way.
    private func run(_ body: @escaping () async throws -> String?) {
        busy = true
        Task {
            defer { busy = false }
            do {
                result = try await body()
                failed = false
            } catch {
                result = (error as? MultisigTxError)?.errorDescription ?? describeRefusal(error)
                failed = true
                await reload()
            }
        }
    }
}
