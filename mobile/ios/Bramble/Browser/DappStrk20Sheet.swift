import BrambleCore
import SwiftUI

/// A STRK20 site card (register, balance disclosure, shadow commitment, private invoke), as the
/// extension's `approval-cards.ts` shows it, then the approved flow's fee review and outcome; twin
/// of Android's `DappStrk20Sheet`. Approve starts `DappStrk20Flow`; only a fee review's Confirm
/// signs or relays a write.
struct DappStrk20Sheet: View {
    @Environment(WalletStore.self) private var store
    @State private var armed = false
    let card: DappRequestSink.Card
    let bridge: BrowserBridge
    let leave: () -> Void

    private var flow: DappStrk20Flow { bridge.sink.strk20 }
    private var running: Bool { flow.active?.id == card.id }

    var body: some View {
        if let copy = DappStrk20Cards.copy(card.kind, origin: card.origin) {
            DappApprovalSheet(card: card, title: copy.title) {
                review(copy)
            }
            .task(id: card.id) {
                armed = await armDappApproval()
            }
        }
    }

    @ViewBuilder
    private func review(_ copy: Strk20CardCopy) -> some View {
        if let network = DappStrk20Cards.network(card.kind) { StatusLine(text: networkName(network)) }
        Text(copy.address).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
        ForEach(Array(copy.lines.enumerated()), id: \.offset) { _, line in StatusLine(text: line) }
        if let hint = copy.hint { StatusLine(text: hint) }
        StatusLine(text: copy.constraints, tone: .muted)
        if running {
            progress
            if !flow.writing {
                PillButton(DappCopy.leaveSite, kind: .ghost) {
                    flow.close()
                    leave()
                }
            }
        } else {
            let poisoned = if case .strk20Invoke(_, _, _, _, true, _) = card.kind { true } else { false }
            if poisoned { StatusLine(text: DappCopy.signWontSend, tone: .danger) }
            HStack(spacing: BrambleSpace.sm) {
                PillButton(DappCopy.signDeny, kind: .secondary) { bridge.deny(card) }
                PillButton(copy.action, icon: .check) {
                    flow.approve(card) { bridge.deliver($0) }
                    store.scheduleIdleLock()
                }
                .disabled(!armed || card.blocked || poisoned || store.busy)
            }
            PillButton(DappCopy.leaveSite, kind: .ghost) {
                bridge.deny(card)
                leave()
            }
        }
    }

    @ViewBuilder private var progress: some View {
        switch flow.stage {
        case .working:
            StatusLine(text: flow.writing ? SendCopy.titleConfirming : DappCopy.strk20Working)
            StatusLine(text: DappCopy.strk20WorkingHint, tone: .muted)

        case let .feeReview(review):
            ForEach(SendReviewCopy.risks(review), id: \.self) { StatusLine(text: $0, tone: .danger) }
            SendCostBox(cost: SendReviewCopy.cost(review)) { flow.retryFee() }
            decision(enabled: review.canConfirm)

        case let .invokeFee(fee):
            StatusLine(text: DappCopy.strk20RelayTitle)
            detail(DappCopy.strk20RelayToken, fee.token)
            detail(DappCopy.strk20RelayAmount, fee.amount)
            detail(DappCopy.strk20RelayRecipient, fee.recipient)
            decision(enabled: true)

        case .failed:
            StatusLine(text: DappCopy.strk20RequestFailedNotice, tone: .danger)
            PillButton(DappCopy.closeRequest, kind: .secondary) { flow.close() }

        case .unknown:
            StatusLine(text: PrivacyCopy.failureStatusUnknown, tone: .danger)
            PillButton(DappCopy.closeRequest, kind: .secondary) { flow.close() }
        }
    }

    private func decision(enabled: Bool) -> some View {
        HStack(spacing: BrambleSpace.sm) {
            PillButton(DappCopy.signDeny, kind: .secondary) { flow.close() }
            PillButton(SendCopy.confirmLabel, icon: .check) { flow.confirm() }
                .disabled(!enabled || store.busy)
        }
    }

    private func detail(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: BrambleSpace.xs) {
            StatusLine(text: label)
            Text(value).brambleText(BrambleTypeScale.mono, mono: true).textSelection(.enabled)
        }
    }
}

/// The core's close-only notice (`DappStrk20Cards.noticeLine`): one line and Close, which answers
/// the site; twin of Android's `DappStrk20NoticeSheet`.
struct DappStrk20NoticeSheet: View {
    let card: DappRequestSink.Card
    let kind: Strk20NoticeKind
    let bridge: BrowserBridge

    var body: some View {
        DappApprovalSheet(card: card, title: nil) {
            StatusLine(text: DappStrk20Cards.noticeLine(kind))
            PillButton(DappCopy.closeRequest, kind: .secondary) { bridge.deny(card) }
        }
    }
}
