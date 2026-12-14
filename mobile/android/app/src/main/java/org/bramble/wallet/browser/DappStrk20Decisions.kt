package org.bramble.wallet.browser

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.DappCard
import org.bramble.core.DappReply
import org.bramble.core.DappSession
import org.bramble.core.DappSettled
import org.bramble.core.DappStrk20Reply
import org.bramble.core.DappStrk20Step
import org.bramble.core.NetworkId
import org.bramble.core.SendStep
import org.bramble.core.StepReply
import org.bramble.core.Strk20InvokeFee
import org.bramble.core.Strk20ProofException
import org.bramble.core.TransferReview
import org.bramble.core.WalletCore
import org.bramble.wallet.RpcPost
import org.bramble.wallet.browser.DappRequestSink.Card
import org.bramble.wallet.browser.DappRequestSink.Settled
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.send.RpcEndpoint

/** A private-balance read's `Post` carries no deadline of its own: the read driver's 60 s. */
private const val READ_POST_TIMEOUT_MS = 60_000uL

/** Where an approved STRK20 card stands while the browser drives it. */
internal sealed interface Strk20Stage {
    /** Proving, reading or relaying: no decision is open. */
    data object Working : Strk20Stage

    /** A registration's exact transaction and fee, waiting for Confirm. */
    data class FeeReview(
        val review: TransferReview,
    ) : Strk20Stage

    /** A private invoke's relay fee withdrawal, waiting for Confirm. */
    data class InvokeFee(
        val fee: Strk20InvokeFee,
    ) : Strk20Stage

    /** The request was refused after approval: the page has its answer. */
    data object Failed : Strk20Stage

    /** The relay write may still land: the page has its refusal, the wallet its record. */
    data object Unknown : Strk20Stage
}

/**
 * Drives one approved STRK20 card (`approve_strk20`, `advance_strk20`, `cancel_strk20`) on the
 * main thread, as [DappDecisions] does the other cards. Every proof, read and relay step goes
 * through the single-signer journeys' [Strk20ProofDriver] (docs/privacy-writes.md): a `Post` only
 * inside the bundled gateway, its body sent unread and zeroed, every RPC on one node that proved
 * the chain. A step on another network than the card's is refused. A relay write (`InvokeExecute`)
 * or a registration's broadcast is posted once under `NonCancellable`, and its reply always goes
 * back to the core; from then on [close] cannot abandon it. The core owns every check, the
 * viewing key and the scope record; nothing here reads a body.
 */
internal class DappStrk20Decisions(
    /** The session's `approve_strk20`, `advance_strk20` and `cancel_strk20`. */
    private val session: Strk20Calls,
    private val finish: (List<DappSettled>) -> List<Settled>,
    private val now: () -> Double,
    private val driverFor: (NetworkId) -> Strk20ProofDriver,
    private val unixMs: () -> ULong = { System.currentTimeMillis().toULong() },
) {
    /** The three session calls this drives, apart so a test can script them without the core. */
    data class Strk20Calls(
        val approveStrk20: (String, Double) -> DappStrk20Step,
        val advanceStrk20: (String, DappStrk20Reply) -> DappStrk20Step,
        val cancelStrk20: (String) -> DappStrk20Step,
    )

    /** The approved card while it runs or shows its outcome; the core no longer lists it. */
    var active by mutableStateOf<Card?>(null)
        private set

    var stage by mutableStateOf<Strk20Stage>(Strk20Stage.Working)
        private set

    /** True from a write's dispatch until it settles: the run then outlives a page that leaves. */
    var writing by mutableStateOf(false)
        private set

    private var job: Job? = null

    /** The flow's one driver: the registration's send rides the node its proof proved. */
    private var driver: Strk20ProofDriver? = null
    private var deliver: (List<Settled>) -> Unit = {}

    /** The person approved [card]: runs it in [scope] until a review or its outcome. */
    fun approve(
        card: Card,
        scope: CoroutineScope,
        deliver: (List<Settled>) -> Unit,
    ) {
        val network = card.kind.strk20Network() ?: return
        if (active != null) return
        active = card
        stage = Strk20Stage.Working
        this.deliver = deliver
        val driver = driverFor(network).also { driver = it }
        job = scope.launch { run(card, network, driver) { session.approveStrk20(card.id, now()) } }
    }

    /** Confirm on the open fee review: the registration broadcasts, the invoke relays. */
    fun confirm(scope: CoroutineScope) {
        val reply =
            when (stage) {
                is Strk20Stage.FeeReview -> DappStrk20Reply.Send(StepReply.Confirm)
                is Strk20Stage.InvokeFee -> DappStrk20Reply.ConfirmInvoke(unixMs())
                else -> null
            }
        reply?.let { resume(scope, it) }
    }

    /** Retry on a registration fee review whose estimate failed. */
    fun retryFee(scope: CoroutineScope) {
        if (stage is Strk20Stage.FeeReview) resume(scope, DappStrk20Reply.Send(StepReply.RetryEstimate))
    }

    private fun resume(
        scope: CoroutineScope,
        reply: DappStrk20Reply,
    ) {
        val card = active
        val network = card?.kind?.strk20Network()
        val driver = driver
        if (card == null || network == null || driver == null) return
        stage = Strk20Stage.Working
        job = scope.launch { run(card, network, driver) { session.advanceStrk20(card.id, reply) } }
    }

    /**
     * Deny on a review, Close on an outcome, or the page left: cancels the core flow (113 to the
     * page before anything was signed) unless a write is in flight, which keeps running.
     */
    fun close() {
        val card = active ?: return
        if (writing) return
        job?.cancel()
        val replies = (session.cancelStrk20(card.id) as? DappStrk20Step.Settled)?.replies.orEmpty()
        deliver(finish(replies))
        end()
    }

    private suspend fun run(
        card: Card,
        network: NetworkId,
        driver: Strk20ProofDriver,
        first: () -> DappStrk20Step,
    ) {
        try {
            var step = withContext(Dispatchers.Default + NonCancellable) { first() }
            // The core claimed the card: refresh the sink's queue now, not at the outcome.
            finish(emptyList())
            while (true) {
                val reply = reply(step, network, driver) ?: return
                // A closed flow (or a newer card) is not this loop's to drive any more.
                if (active?.id != card.id || (!writing && !currentCoroutineContext().isActive)) return
                step = withContext(Dispatchers.Default + NonCancellable) { session.advanceStrk20(card.id, reply) }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (ignored: Strk20ProofException) {
            // A step this host will not answer: the core flow ends, and the page hears the refusal.
            settle((session.cancelStrk20(card.id) as? DappStrk20Step.Settled)?.replies.orEmpty(), unknown = false)
        }
    }

    /** The reply to [step], or null once it needs the person or has settled. */
    private suspend fun reply(
        step: DappStrk20Step,
        network: NetworkId,
        driver: Strk20ProofDriver,
    ): DappStrk20Reply? {
        fun same(other: NetworkId) {
            if (other != network) throw Strk20ProofException.Refused()
        }
        return when (step) {
            is DappStrk20Step.Read -> {
                same(step.network)
                DappStrk20Reply.Privacy(driver.answer(step.step, driver.clock() + READ_POST_TIMEOUT_MS))
            }

            is DappStrk20Step.Prepare -> {
                same(step.network)
                DappStrk20Reply.Privacy(driver.answer(step.step) ?: throw Strk20ProofException.Refused())
            }

            is DappStrk20Step.Send -> {
                same(step.network)
                DappStrk20Reply.Send(send(driver.endpoint, step.step))
            }

            is DappStrk20Step.InvokeQuote -> {
                val request = step.request
                DappStrk20Reply.Privacy(
                    driver.post(request.id, request.url, request.body, request.deadlineMs, request.maxResponseBytes),
                )
            }

            is DappStrk20Step.InvokeExecute -> {
                writing = true
                val request = step.request
                withContext(NonCancellable) {
                    DappStrk20Reply.Privacy(
                        driver.post(
                            request.id,
                            request.url,
                            request.body,
                            request.deadlineMs,
                            request.maxResponseBytes,
                        ),
                    )
                }
            }

            is DappStrk20Step.FeeReview -> {
                stage = Strk20Stage.FeeReview(step.review)
                null
            }

            is DappStrk20Step.InvokeFeeReview -> {
                stage = Strk20Stage.InvokeFee(step.fee)
                null
            }

            is DappStrk20Step.Settled -> {
                settle(step.replies, unknown = false)
                null
            }

            is DappStrk20Step.InvokeOutcomeUnknown -> {
                settle(step.replies, unknown = true)
                null
            }
        }
    }

    /** One registration transaction step, on the proof's node; a write is posted once. */
    private suspend fun send(
        endpoint: RpcEndpoint,
        step: SendStep,
    ): StepReply =
        when (step) {
            is SendStep.Rpc -> {
                if (step.isWrite) writing = true
                withContext(NonCancellable) { endpoint.exchange(step.id, step.body, step.purpose, step.isWrite) }
            }

            is SendStep.Wait -> {
                delay(step.delayMs.toLong())
                StepReply.WaitElapsed
            }

            // A Ledger account has no STRK20 lane: the core refuses it before any device step.
            is SendStep.Device, is SendStep.DeviceRetry -> {
                throw Strk20ProofException.Refused()
            }

            else -> {
                throw Strk20ProofException.Refused()
            }
        }

    private fun settle(
        replies: List<DappSettled>,
        unknown: Boolean,
    ) {
        deliver(finish(replies))
        writing = false
        val failed = replies.any { it.reply is DappReply.Error }
        when {
            unknown -> stage = Strk20Stage.Unknown
            failed -> stage = Strk20Stage.Failed
            else -> end()
        }
    }

    private fun end() {
        active = null
        job = null
        driver = null
        writing = false
        stage = Strk20Stage.Working
    }
}

/**
 * The browser's [DappStrk20Decisions] over [session]: proofs, reads and relays through a
 * [Strk20ProofDriver] on one node of the card's network ([endpointNetwork] over [rpc]).
 */
internal fun dappStrk20Decisions(
    session: DappSession,
    core: WalletCore,
    rpc: RpcPost,
    now: () -> Double,
    finish: (List<DappSettled>) -> List<Settled>,
): DappStrk20Decisions =
    DappStrk20Decisions(
        DappStrk20Decisions.Strk20Calls(session::approveStrk20, session::advanceStrk20, session::cancelStrk20),
        finish,
        now,
        { network ->
            Strk20ProofDriver(RpcEndpoint(endpointNetwork(network, core), rpc), network, {
                SystemClock.elapsedRealtime().toULong()
            })
        },
    )

/** The network a STRK20 card was reviewed on; null for any other card. */
internal fun DappCard.strk20Network(): NetworkId? =
    when (this) {
        is DappCard.Strk20Register -> network
        is DappCard.Strk20Balances -> network
        is DappCard.Strk20ShadowCommitment -> network
        is DappCard.Strk20Invoke -> network
        else -> null
    }
