package org.bramble.wallet.browser

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.bramble.core.CoreException
import org.bramble.core.DappCard
import org.bramble.core.DappInvokeStart
import org.bramble.core.RiskFlagCode
import org.bramble.core.SendException
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.TransferReview
import org.bramble.core.TxStatus
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.feeBalance
import org.bramble.wallet.send.CostBox
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.SendDriver
import org.bramble.wallet.send.SendFailureText
import org.bramble.wallet.send.reviewCost
import org.bramble.wallet.ui.collectAccounts

/** The dapp card opens a core plan. Only the fee review's Confirm can sign and submit. */
@Composable
internal fun DappInvokeSheet(
    store: WalletStore,
    bridge: BrowserBridge,
    card: DappRequestSink.Card,
    invoke: DappCard.Invoke,
    leave: () -> Unit,
) {
    val flow = remember(card.id) { DappInvokeFlow(store, bridge, card, invoke) }
    DisposableEffect(flow) {
        onDispose {
            flow.abandon()
            // A removed screen must not leave a held card for the next browser visit.
            if (bridge.sink.invoking?.id == card.id) bridge.sink.decisions.closeInvoke()
        }
    }
    val poisoned = invoke.flags.any { it.code == RiskFlagCode.ADDRESS_POISONING }
    val canAct =
        approvalArmed(card.id) &&
            !card.blocked &&
            !poisoned &&
            !store.busy.collectAsState().value &&
            store.collectAccounts().active?.id == invoke.accountId
    DappApprovalSheet(card, DappCopy.invokeTitle) {
        StatusLine(networkName(invoke.network))
        DappAddress(invoke.address)
        invoke.callSummaries.forEach { StatusLine(it) }
        flow.risks.forEach { StatusLine(it.message, StatusTone.DANGER) }
        if (poisoned) StatusLine(DappCopy.signWontSend, StatusTone.DANGER)
        InvokeControls(flow, canAct)
        if (flow.stage != InvokeStage.Submitting) {
            LeaveSite {
                if (flow.stage == InvokeStage.Request) flow.decline() else flow.close()
                leave()
            }
        }
    }
}

@Composable
private fun InvokeControls(
    flow: DappInvokeFlow,
    canAct: Boolean,
) {
    val scope = rememberCoroutineScope()
    when (val stage = flow.stage) {
        InvokeStage.Request -> {
            DappApprovalActions(DappCopy.reviewFee, canAct, flow::decline) { scope.launch { flow.start() } }
        }

        InvokeStage.Estimating -> {
            StatusLine(DappCopy.checkingFee)
            PillButton(DappCopy.signDeny, kind = PillKind.SECONDARY, onClick = flow::close)
        }

        is InvokeStage.Review -> {
            if (stage.review.requiresDeployment) StatusLine(SendCopy.deployNote)
            CostBox(reviewCost(stage.review)) { scope.launch { flow.retryFee() } }
            DappApprovalActions(SendCopy.confirmLabel, canAct && stage.review.canConfirm, flow::close) {
                scope.launch { flow.confirm() }
            }
        }

        InvokeStage.Submitting -> {
            StatusLine(SendCopy.titleConfirming)
        }

        is InvokeStage.Finished -> {
            StatusLine(stage.message, if (stage.failed) StatusTone.DANGER else StatusTone.MUTED)
            PillButton(DappCopy.closeRequest, kind = PillKind.SECONDARY, onClick = flow::close)
        }
    }
}

/** States the browser presents while it owns one core-reviewed invoke plan. */
private sealed interface InvokeStage {
    data object Request : InvokeStage

    data object Estimating : InvokeStage

    data class Review(
        val review: TransferReview,
    ) : InvokeStage

    data object Submitting : InvokeStage

    data class Finished(
        val message: String,
        val failed: Boolean = false,
    ) : InvokeStage
}

private class DappInvokeFlow(
    private val store: WalletStore,
    private val bridge: BrowserBridge,
    private val card: DappRequestSink.Card,
    private val invoke: DappCard.Invoke,
) {
    var stage: InvokeStage by mutableStateOf(InvokeStage.Request)
        private set
    private var driver: SendDriver? = null
    val risks get() = driver?.plan?.riskFlags() ?: invoke.flags

    suspend fun start() {
        if (stage != InvokeStage.Request) return
        val account = store.activeRecord?.takeIf { it.id == invoke.accountId && it.network == invoke.network } ?: return
        val feeBalance =
            store.feeBalance.takeIf {
                store.portfolio.scope.value
                    ?.accountId == account.id
            }
        when (val start = bridge.sink.decisions.invoke(card, feeBalance)) {
            is DappInvokeStart.Settled -> {
                bridge.deliver(bridge.sink.decisions.invokeRefused(start))
            }

            // Only for a presented multisig's card, which the sink declines on arrival.
            is DappInvokeStart.MultisigRead, is DappInvokeStart.MultisigProposal -> {}

            is DappInvokeStart.Plan -> {
                store.plans += start.plan
                driver =
                    SendDriver(
                        start.plan,
                        endpointNetwork(invoke.network, store.walletCore),
                        store.rpc.transport,
                        account,
                    )
                stage = InvokeStage.Estimating
            }
        }
        store.scheduleIdleLock()
        if (stage == InvokeStage.Estimating) drive(StepReply.Start)
    }

    suspend fun retryFee() {
        if (stage !is InvokeStage.Review) return
        stage = InvokeStage.Estimating
        driver?.releaseEndpoint()
        drive(StepReply.RetryEstimate)
    }

    suspend fun confirm() {
        val review = (stage as? InvokeStage.Review)?.review ?: return
        if (!review.canConfirm || store.activeRecord?.id != invoke.accountId) return
        if (bridge.sink.isBlockedSite(card.origin)) {
            close()
        } else {
            stage = InvokeStage.Submitting
            bridge.sink.decisions.submitting = true
            drive(StepReply.Confirm)
        }
    }

    fun decline() {
        bridge.deliver(bridge.sink.deny(card))
    }

    fun close() {
        abandon()
        bridge.sink.decisions.closeInvoke()
    }

    fun abandon() {
        val plan = driver?.plan ?: return
        plan.cancel()
        store.plans.remove(plan)
        driver = null
        bridge.sink.decisions.submitting = false
        settle()
    }

    private fun settle() = bridge.deliver(bridge.sink.decisions.settleInvoke(card))

    private suspend fun drive(reply: StepReply) {
        val driver = driver ?: return

        // A closed plan (a lock) or a core refusal ends the request with its own failure, never a crash.
        fun interrupt() {
            val interrupted = driver.plan.interruptedFailure() ?: SendFailure(SendFailureCode.LOCKED, null, null)
            abandon()
            if (bridge.sink.invoking?.id == card.id) stage = invokeFailure(interrupted)
        }
        try {
            var step = driver.run(reply)
            settle()
            if (step is SendStep.Broadcast && bridge.sink.invoking?.id == card.id) {
                step = driver.run(StepReply.Proceed)
                settle()
            }
            if (bridge.sink.invoking?.id != card.id) return
            bridge.sink.decisions.submitting = false
            stage = stageFor(step, driver)
        } catch (cancelled: CancellationException) {
            abandon()
            throw cancelled
        } catch (ignored: SendException) {
            interrupt()
        } catch (ignored: CoreException) {
            interrupt()
        }
    }

    private fun stageFor(
        step: SendStep,
        driver: SendDriver,
    ): InvokeStage =
        when (step) {
            SendStep.Review -> {
                driver.plan.currentReview()?.let { InvokeStage.Review(it) } ?: unexpectedStep()
            }

            is SendStep.Finished -> {
                invokeResult(step.status).also {
                    store.appScope.launch { store.portfolio.reloadActivity() }
                }
            }

            is SendStep.Failed -> {
                invokeFailure(step.failure)
            }

            else -> {
                unexpectedStep()
            }
        }

    private fun unexpectedStep(): InvokeStage.Finished {
        abandon()
        return invokeFailure(SendFailure(SendFailureCode.NODE_ERROR, null, null))
    }
}

private fun invokeResult(status: TxStatus): InvokeStage.Finished =
    when (status) {
        TxStatus.ACCEPTED -> InvokeStage.Finished(SendCopy.toastConfirmed)
        TxStatus.PRECONFIRMED -> InvokeStage.Finished(SendCopy.toastPreconfirmed)
        TxStatus.PENDING -> InvokeStage.Finished(SendCopy.pendingKicker)
        TxStatus.REJECTED -> InvokeStage.Finished(SendCopy.rejectedMessage, failed = true)
        TxStatus.REVERTED -> InvokeStage.Finished(SendCopy.revertedMessage, failed = true)
    }

private fun invokeFailure(failure: SendFailure): InvokeStage.Finished =
    InvokeStage.Finished(SendFailureText.message(failure), failed = true)
