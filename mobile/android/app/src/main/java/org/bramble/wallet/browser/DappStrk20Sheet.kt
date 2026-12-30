package org.bramble.wallet.browser

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import org.bramble.core.DappCard
import org.bramble.core.Strk20NoticeKind
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.send.CostBox
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.reviewCost
import org.bramble.wallet.send.reviewRisks

/**
 * A STRK20 site card (register, balance disclosure, shadow commitment, private invoke), as the
 * extension's `approval-cards.ts` shows it, then the approved flow's fee review and outcome, or the
 * core's close-only notice. Approve starts [DappStrk20Decisions]; only a fee review's Confirm signs or
 * relays a write.
 */
@Composable
internal fun DappStrk20Sheet(
    store: WalletStore,
    bridge: BrowserBridge,
    card: DappRequestSink.Card,
    back: () -> Unit,
) {
    (card.kind as? DappCard.Strk20Notice)?.let { return DappStrk20NoticeSheet(bridge, card, it.kind) }
    val sink = bridge.sink
    val flow = sink.strk20
    val copy = strk20Copy(card.kind, card.origin) ?: return
    val running = flow.active?.id == card.id
    val busy by store.busy.collectAsState()
    DappApprovalSheet(card, copy.title) {
        card.kind.strk20Network()?.let { StatusLine(networkName(it)) }
        DappAddress(copy.address)
        copy.lines.forEach { StatusLine(it) }
        copy.hint?.let { StatusLine(it) }
        StatusLine(copy.constraints, StatusTone.MUTED)
        if (!running) {
            val poisoned = (card.kind as? DappCard.Strk20Invoke)?.addressPoisoning == true
            if (poisoned) StatusLine(DappCopy.signWontSend, StatusTone.DANGER)
            val allowed = approvalArmed(card.id) && !card.blocked && !poisoned && !busy
            DappApprovalActions(copy.action, allowed, { bridge.deliver(sink.deny(card)) }) {
                flow.approve(card, store.appScope, bridge::deliver)
                store.scheduleIdleLock()
            }
            LeaveSite {
                bridge.deliver(sink.deny(card))
                back()
            }
        } else {
            Strk20Progress(store, flow)
            if (!flow.writing) {
                LeaveSite {
                    flow.close()
                    back()
                }
            }
        }
    }
}

/** The approved flow: working, a fee review, or its outcome. */
@Composable
private fun Strk20Progress(
    store: WalletStore,
    flow: DappStrk20Decisions,
) {
    val busy by store.busy.collectAsState()
    when (val stage = flow.stage) {
        Strk20Stage.Working -> {
            StatusLine(if (flow.writing) SendCopy.titleConfirming else DappCopy.strk20Working)
            StatusLine(DappCopy.strk20WorkingHint, StatusTone.MUTED)
        }

        is Strk20Stage.FeeReview -> {
            reviewRisks(stage.review).forEach { StatusLine(it, StatusTone.DANGER) }
            CostBox(reviewCost(stage.review)) { flow.retryFee(store.appScope) }
            DappApprovalActions(SendCopy.confirmLabel, stage.review.canConfirm && !busy, flow::close) {
                flow.confirm(store.appScope)
            }
        }

        is Strk20Stage.InvokeFee -> {
            StatusLine(DappCopy.strk20RelayTitle)
            StatusLine(DappCopy.strk20RelayToken)
            DappAddress(stage.fee.token)
            StatusLine(DappCopy.strk20RelayAmount)
            DappAddress(stage.fee.amount)
            StatusLine(DappCopy.strk20RelayRecipient)
            DappAddress(stage.fee.recipient)
            DappApprovalActions(SendCopy.confirmLabel, !busy, flow::close) { flow.confirm(store.appScope) }
        }

        Strk20Stage.Failed -> {
            StatusLine(DappCopy.strk20RequestFailedNotice, StatusTone.DANGER)
            PillButton(DappCopy.closeRequest, kind = PillKind.SECONDARY, onClick = flow::close)
        }

        Strk20Stage.Unknown -> {
            StatusLine(PrivacyCopy.failureStatusUnknown, StatusTone.DANGER)
            PillButton(DappCopy.closeRequest, kind = PillKind.SECONDARY, onClick = flow::close)
        }
    }
}

/** The core's close-only notice ([strk20NoticeLine]): one line and Close, which answers the site. */
@Composable
internal fun DappStrk20NoticeSheet(
    bridge: BrowserBridge,
    card: DappRequestSink.Card,
    kind: Strk20NoticeKind,
) = DappApprovalSheet(card, null) {
    StatusLine(strk20NoticeLine(kind))
    PillButton(DappCopy.closeRequest, kind = PillKind.SECONDARY) { bridge.deliver(bridge.sink.deny(card)) }
}
