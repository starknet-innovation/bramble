import BrambleCore
import SwiftUI

/// The dapp card opens a core transfer plan. Only the fee review's Confirm can sign and submit it.
/// A presented multisig's card (wallet-core `docs/dapp-host.md`) runs the same plan at threshold 1,
/// signed by this wallet's member; above 1, approving stores the calls for the other signers and
/// sends nothing.
struct DappInvokeSheet: View {
    private enum Stage {
        /// `proposing`: a threshold-above-1 proposal is being stored. It has no Deny: once started it
        /// runs to the end and answers the page (Leave site withdraws the page instead).
        case request, estimating, proposing, review, submitting, finished
    }

    @Environment(WalletStore.self) private var store
    @State private var armed = false
    @State private var stage = Stage.request
    @State private var driver: SendDriver?
    @State private var review: TransferReview?
    @State private var status: String?
    @State private var failed = false
    let card: DappRequestSink.Card
    let bridge: BrowserBridge
    let leave: () -> Void

    var body: some View {
        DappApprovalSheet(card: card, title: DappCopy.invokeTitle) {
            if case let .invoke(accountId, address, network, calls, flags, _) = card.kind {
                StatusLine(text: networkName(network))
                Text(address).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
                ForEach(Array(calls.enumerated()), id: \.offset) { _, call in StatusLine(text: call) }
                if proposes { StatusLine(text: DappCopy.invokeProposal) }
                ForEach(driver?.plan.riskFlags() ?? flags, id: \.self) { StatusLine(text: $0.message, tone: .danger) }
                controls(accountId, network: network, blocked: flags.contains { $0.code == .addressPoisoning })
            }
        }
        .ledgerSigning()
        .task(id: card.id) { armed = await armDappApproval() }
        // A proposal, like a submit, keeps its sheet when the page navigates away.
        .onChange(of: stage) { _, next in bridge.sink.submitting = next == .submitting || next == .proposing }
        .onDisappear { teardown() }
    }

    @ViewBuilder
    private func controls(_ accountId: String, network: NetworkId, blocked: Bool) -> some View {
        let canAct = armed && !card.blocked && !blocked && !store.busy && presents(accountId)
        switch stage {
        case .request:
            if blocked { StatusLine(text: DappCopy.signWontSend, tone: .danger) }
            HStack(spacing: BrambleSpace.sm) {
                PillButton(DappCopy.signDeny, kind: .secondary) { bridge.deny(card) }
                PillButton(proposes ? DappCopy.invokeSaveForSigners : DappCopy.reviewFee, icon: .check) {
                    if presents(accountId) { start(accountId, network: network) }
                }
                .disabled(!canAct)
            }

        case .estimating:
            StatusLine(text: DappCopy.checkingFee)
            PillButton(DappCopy.signDeny, kind: .secondary, action: close)

        case .proposing:
            StatusLine(text: DappCopy.checkingFee)

        case .review:
            if let review {
                if review.requiresDeployment { StatusLine(text: SendCopy.deployNote) }
                SendCostBox(cost: SendReviewCopy.cost(review)) { retryFee() }
                HStack(spacing: BrambleSpace.sm) {
                    PillButton(DappCopy.signDeny, kind: .secondary, action: close)
                    PillButton(SendCopy.confirmLabel, icon: .check) {
                        confirm(accountId)
                    }
                    .disabled(!canAct || !review.canConfirm)
                }
            }

        case .submitting:
            StatusLine(text: SendCopy.titleConfirming)

        case .finished:
            if let status { StatusLine(text: status, tone: failed ? .danger : .muted) }
            PillButton(DappCopy.closeRequest, kind: .secondary, action: close)
        }
        if stage != .submitting {
            PillButton(DappCopy.leaveSite, kind: .ghost) {
                if stage == .request { bridge.deny(card) } else { close() }
                leave()
            }
        }
    }

    /// Above threshold 1 approving saves a proposal rather than sending.
    private var proposes: Bool { (DappRequestSink.multisigThreshold(card.kind) ?? 0) > 1 }

    /// Whether `accountId` is the account sites see now: the presented multisig for its card, else
    /// the active account.
    private func presents(_ accountId: String) -> Bool {
        guard DappRequestSink.multisigThreshold(card.kind) != nil else { return store.activeRecord?.id == accountId }
        return bridge.sink.presented == .multisig(accountId)
    }

    /// The account a plan signs with: the active one, or for a multisig this wallet's member (for
    /// a Ledger member's device sheet; the core picks and checks the member itself).
    private func signer(for accountId: String) -> AccountRecord? {
        guard DappRequestSink.multisigThreshold(card.kind) != nil else { return store.activeRecord }
        let members = store.coordination.multisigs.first { $0.id == accountId }?.localSignerAccountIds ?? []
        return store.records.first { members.contains($0.id) }
    }

    private func start(_ accountId: String, network: NetworkId) {
        guard stage == .request else { return }
        let account = signer(for: accountId)
        // ponytail: a multisig's STRK is not read here; nil is "unknown" to the core.
        let feeBalance = store.portfolio.scope?.accountId == accountId ? store.balances["STRK"] : nil
        switch bridge.sink.invoke(card, feeBalance: feeBalance) {
        case let .settled(replies):
            let settled = bridge.sink.finish(replies)
            bridge.deliver(settled)
            // A multisig's card stays up to show why (no member held, a refusal).
            if bridge.sink.invoking?.id == card.id { finish(DappRequestSink.message(settled), failed: true) }

        case let .multisigRead(read):
            stage = .proposing
            Task {
                let proposed = await bridge.sink.propose(card, read: read, network: network)
                bridge.deliver(proposed.settled)
                finish(DappRequestSink.message(proposed.settled), failed: !proposed.saved)
                await store.coordination.refresh()
            }

        case .multisigProposal:
            // Only `propose` returns it.
            break

        case let .plan(plan):
            store.plans.append(plan)
            driver = SendDriver(
                plan: plan,
                network: endpointNetwork(network, wallet: store.core),
                transport: store.rpc.transport,
                account: account
            )
            stage = .estimating
            Task { await drive(.start) }
        }
        store.scheduleIdleLock()
    }

    private func confirm(_ accountId: String) {
        guard stage == .review, review?.canConfirm == true, presents(accountId) else { return }
        if bridge.sink.isBlockedSite(card.origin) {
            close()
        } else {
            stage = .submitting
            bridge.sink.submitting = true
            Task { await drive(.confirm) }
        }
    }

    private func retryFee() {
        guard stage == .review, let driver else { return }
        stage = .estimating
        Task {
            await driver.releaseEndpoint()
            await drive(.retryEstimate)
        }
    }

    private func drive(_ reply: StepReply) async {
        guard let driver else { return }
        do {
            var step = try await driver.run(from: reply)
            bridge.deliver(bridge.sink.settleInvoke(card))
            guard bridge.sink.invoking?.id == card.id else { return }
            if case .broadcast = step {
                step = try await driver.run(from: .proceed)
                bridge.deliver(bridge.sink.settleInvoke(card))
            }
            guard bridge.sink.invoking?.id == card.id else { return }
            switch step {
            case .review:
                review = driver.plan.currentReview()
                stage = .review

            case let .finished(result, _, _):
                showResult(result)

            case let .failed(failure):
                showFailure(failure)

            default:
                driver.plan.cancel()
                bridge.deliver(bridge.sink.settleInvoke(card))
                showFailure(SendFailure(code: .nodeError, hash: nil))
            }
        } catch {
            let failure = driver.plan.interruptedFailure() ?? SendFailure(code: .locked, hash: nil)
            driver.plan.cancel()
            bridge.deliver(bridge.sink.settleInvoke(card))
            if bridge.sink.invoking?.id == card.id { showFailure(failure) }
        }
    }

    private func showResult(_ result: TxStatus) {
        stage = .finished
        switch result {
        case .accepted:
            status = SendCopy.toastConfirmed

        case .preconfirmed:
            status = SendCopy.toastPreconfirmed

        case .pending:
            status = SendCopy.pendingKicker

        case .rejected:
            status = SendCopy.rejectedMessage

        case .reverted:
            status = SendCopy.revertedMessage
        }
        failed = result == .rejected || result == .reverted
        Task { await store.refreshSendState() }
    }

    private func showFailure(_ failure: SendFailure) {
        finish(SendFailureText.message(failure), failed: true)
    }

    private func finish(_ message: String?, failed: Bool) {
        self.failed = failed
        status = message
        stage = .finished
    }

    private func close() {
        abandon()
        bridge.sink.closeInvoke()
    }

    /// A removed sheet must not leave a held card for the next browser visit.
    private func teardown() {
        abandon()
        if bridge.sink.invoking?.id == card.id { bridge.sink.closeInvoke() }
    }

    private func abandon() {
        guard let driver else { return }
        driver.plan.cancel()
        store.plans.removeAll { $0 === driver.plan }
        self.driver = nil
        bridge.sink.submitting = false
        bridge.deliver(bridge.sink.settleInvoke(card))
    }
}
