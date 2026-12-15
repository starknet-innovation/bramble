package org.bramble.wallet.privacy

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.CoreException
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.StepReply
import org.bramble.core.Strk20InvokeFee
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ShadowAccountEntry
import org.bramble.core.Strk20ShadowBalanceReadInterface
import org.bramble.core.Strk20ShadowBalanceStep
import org.bramble.core.Strk20ShadowBalances
import org.bramble.core.Strk20ShadowScope
import org.bramble.core.Strk20ShadowSweepInterface
import org.bramble.core.Strk20ShadowSweepReview
import org.bramble.core.Strk20ShadowSweepStep
import org.bramble.core.TokenInfo
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.WalletStore
import org.bramble.wallet.browser.DappCopy
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.refreshBalances
import org.bramble.wallet.send.RpcEndpoint
import org.bramble.wallet.send.SendFailureText
import kotlin.coroutines.cancellation.CancellationException

/**
 * A scope's shadow account balance read (`prepareStrk20ShadowBalances`, the extension's
 * `readShadowAccounts`), twin of the iOS `ShadowBalances`, run only when the person taps Check
 * balances: the first request sends the scope's partial commitment and the balance reads name each
 * shadow address, so the RPC node can link them. The core builds every body and judges every reply.
 */
object ShadowBalances {
    /** The balance route's fallback code, with reviewed copy in `friendlyError`. */
    const val UNAVAILABLE = "shadow_account_balances_unavailable"
    private const val HEX = 16

    /** What a read gave: the listed accounts ([listed]) or the extension's text for the refusal. */
    data class Outcome(
        /** The listed accounts, or null when refused. */
        val listed: Strk20ShadowBalances?,
        /** The refusal's text, for `friendlyError`. */
        val error: String? = null,
    )

    /** Runs the read [open] gives to its end on [endpoint]; a refusal to open is the core's text. */
    suspend fun run(
        open: () -> Strk20ShadowBalanceReadInterface,
        endpoint: RpcEndpoint,
    ): Outcome {
        val read =
            try {
                withContext(Dispatchers.Default) { open() }
            } catch (refused: CoreException) {
                return Outcome(null, raw(refused) ?: UNAVAILABLE)
            }
        return try {
            var step = withContext(Dispatchers.Default) { read.start() }
            var outcome: Outcome? = null
            while (outcome == null) {
                outcome =
                    when (val current = step) {
                        is Strk20ShadowBalanceStep.Read -> {
                            val replies = shadowRead(current.requests, current.delayMs, endpoint)
                            step = withContext(Dispatchers.Default) { read.answer(replies) }
                            null
                        }

                        is Strk20ShadowBalanceStep.Done -> {
                            Outcome(current.balances)
                        }

                        is Strk20ShadowBalanceStep.Failed -> {
                            Outcome(null, current.error)
                        }
                    }
            }
            outcome
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: CoreException) {
            Outcome(null, UNAVAILABLE)
        }
    }

    /** The extension's text in a core refusal (`InvalidInput`), for `friendlyError`. */
    fun raw(error: CoreException): String? = (error as? CoreException.InvalidInput)?.reason

    /** `#3`: a nonce as the extension labels a shadow account, in base 10. */
    fun label(nonce: String): String = "#" + decimal(nonce)

    private fun decimal(nonce: String): String = nonce.removePrefix("0x").toBigIntegerOrNull(HEX)?.toString() ?: nonce

    /** The held balances on one line (`1.5 STRK, 2 ETH`), or the extension's "No tracked tokens". */
    fun holdings(account: Strk20ShadowAccountEntry): String =
        if (account.balances.isEmpty()) {
            DappCopy.shadowAccountsNothingHeld
        } else {
            account.balances.joinToString(", ") { "${it.formatted} ${it.symbol}" }
        }

    /** Recorded nonces no anonymizer window can list, or null. */
    fun unlisted(balances: Strk20ShadowBalances): String? =
        balances.unlisted.takeIf { it.isNotEmpty() }?.let { nonces ->
            val listed = nonces.joinToString(", #", transform = ::decimal)
            DappCopy.shadowAccountsUnlisted.replace("{nonces}", listed)
        }
}

/** A sweep's stages: preparing, the review, working, then the relay's answer. */
sealed interface SweepStage {
    /** The core is reading, checking and quoting the sweep. */
    data object Proving : SweepStage

    /** The extension's review sentences, generated from its `strk20Review.*` copy. */
    data class Review(
        /** The review's sentences, in order. */
        val lines: List<String>,
    ) : SweepStage

    /** Proving the reviewed sweep and handing it to the relay. */
    data object Working : SweepStage

    /** The relay took it: a hash, still pending on Starknet. */
    data class Submitted(
        /** The relay's transaction hash. */
        val hash: String,
    ) : SweepStage

    /** Not sent, or [unknown] (the write may be on chain). */
    data class Failure(
        /** The friendly reason. */
        val message: String,
        /** Whether the write may have reached the chain. */
        val unknown: Boolean,
    ) : SweepStage
}

/**
 * One shadow account's sweep, twin of the iOS `Strk20Sweep` (the extension's `prepareShadowSweep`):
 * an `OPEN` transfer to this account per tracked token it holds, then a call-less shadow invoke
 * settling all of it back into private notes, always relayed. Both runs live in [scope], which
 * outlives the screen: [close] abandons a review run, but from Confirm on the run settles the
 * relay's answer whatever the screen does.
 */
class Strk20Sweep(
    private val scope: CoroutineScope,
    private val tokens: List<TokenInfo>,
    private val open: () -> Strk20ShadowSweepInterface,
    private val proof: () -> Strk20ProofDriver,
    private val swept: suspend () -> Unit,
    private val unixMs: () -> ULong = { System.currentTimeMillis().toULong() },
) {
    /** The stage on screen. */
    var stage: SweepStage by mutableStateOf(SweepStage.Proving)
        private set

    private var sweep: Strk20ShadowSweepInterface? = null
    private var driver: Strk20ProofDriver? = null
    private var work: Job? = null

    /** Reads, checks and quotes the sweep until its review, in [scope]. */
    fun begin() {
        close()
        stage = SweepStage.Proving
        work = scope.launch { review() }
    }

    /** [begin] awaited in place (tests). */
    suspend fun review() {
        val prover = proof()
        driver = prover
        try {
            val opened = withContext(Dispatchers.Default) { open() }
            sweep = opened
            val first = withContext(Dispatchers.Default) { opened.start() }
            when (val step = prover.sweep(opened, first)) {
                is Strk20ShadowSweepStep.Review -> {
                    stage =
                        SweepStage.Review(sweepLines(step.review, sweepFee(step.review.fee, tokens)))
                }

                is Strk20ShadowSweepStep.Failed -> {
                    fail(step.error)
                }

                else -> {
                    fail(null)
                }
            }
        } catch (cancelled: CancellationException) {
            close()
            throw cancelled
        } catch (refused: Strk20ProofException) {
            fail(rawStrk20Refusal(refused))
        } catch (refused: CoreException) {
            fail(ShadowBalances.raw(refused))
        }
    }

    /** "Confirm sweep": a no-op unless the review is on screen; the run then outlives the screen. */
    fun submit() {
        if (stage !is SweepStage.Review) return
        stage = SweepStage.Working
        work = scope.launch { send() }
    }

    private suspend fun send() {
        val opened = sweep
        val prover = driver
        sweep = null
        if (opened == null || prover == null) return fail(null)
        try {
            val first = withContext(Dispatchers.Default) { opened.confirm(unixMs()) }
            when (val end = prover.sweep(opened, first)) {
                is Strk20ShadowSweepStep.Submitted -> {
                    stage = SweepStage.Submitted(end.transactionHash)
                    swept()
                }

                Strk20ShadowSweepStep.OutcomeUnknown -> {
                    val unknown = SendFailureText.message(SendFailure(SendFailureCode.SUBMISSION_INDETERMINATE, null))
                    stage = SweepStage.Failure(unknown, unknown = true)
                }

                is Strk20ShadowSweepStep.Failed -> {
                    fail(end.error)
                }

                else -> {
                    fail(null)
                }
            }
        } catch (refused: Strk20ProofException) {
            fail(rawStrk20Refusal(refused))
        } catch (_: CoreException) {
            fail(null)
        }
    }

    /** The screen left: cancels a review run and its sweep, never a confirmed one. */
    fun close() {
        if (stage == SweepStage.Working || stage is SweepStage.Submitted) return
        work?.cancel()
        work = null
        sweep?.cancel()
        sweep = null
    }

    private fun fail(raw: String?) {
        close()
        stage = SweepStage.Failure(friendlyError(raw ?: UNAVAILABLE), unknown = false)
    }

    /** The sweep's fallback refusal. */
    companion object {
        /** The sweep route's fallback code, with reviewed copy in `friendlyError`. */
        const val UNAVAILABLE = "shadow_account_sweep_unavailable"
    }
}

/**
 * The extension's sweep review (`prepareShadowSweep`'s summaries), in its words: the sweep, the
 * anonymizer, what settles, and the relay fee ([fee], already in the fee token's units).
 */
fun sweepLines(
    review: Strk20ShadowSweepReview,
    fee: String,
): List<String> =
    listOf(
        DappCopy.strk20ShadowSweep.replace("{nonce}", review.nonce).replace("{origin}", review.origin),
        DappCopy.strk20ShadowAnonymizer.replace("{address}", review.anonymizer),
        DappCopy.strk20ShadowSettles.replace("{tokens}", review.tokens.joinToString(", ")),
        DappCopy.strk20PlanRelay.replace("{fee}", fee),
    )

/**
 * `1.5 STRK` for a known fee token; otherwise the raw amount and token address, which is all that
 * can honestly be said (`strk20PlanText`).
 */
fun sweepFee(
    fee: Strk20InvokeFee,
    tokens: List<TokenInfo>,
): String {
    val token = tokens.firstOrNull { sameAddress(it.address, fee.token) }
    val amount = token?.let { runCatching { formatTokenAmount(fee.amount, it.decimals, it.decimals) }.getOrNull() }
    return if (token != null && amount != null) {
        "$amount ${token.symbol}"
    } else {
        DappCopy.strk20FeeRaw.replace("{amount}", fee.amount).replace("{token}", fee.token)
    }
}

/** Check balances: [scope]'s shadow accounts and tracked balances on the active network's endpoint. */
suspend fun WalletStore.checkShadowBalances(scope: Strk20ShadowScope): ShadowBalances.Outcome {
    val account = activeRecord ?: return ShadowBalances.Outcome(null, ShadowBalances.UNAVAILABLE)
    val core = walletCore
    val preferences = portfolio.preferences
    return ShadowBalances.run(
        { core.prepareStrk20ShadowBalances(account.id, scope.origin, scope.label, preferences) },
        RpcEndpoint(networkInfo, rpc.transport),
    )
}

/** Sweep for the shadow account at [nonce] of [scope], on the private-send relay path. */
fun WalletStore.makeSweep(
    scope: Strk20ShadowScope,
    nonce: String,
): Strk20Sweep? {
    val account = activeRecord ?: return null
    val info = networkInfo
    val transport = rpc.transport
    val core = walletCore
    val preferences = portfolio.preferences
    return Strk20Sweep(
        appScope,
        info.tokens,
        open = { core.prepareStrk20ShadowSweep(account.id, scope.origin, scope.label, nonce, preferences) },
        proof = {
            Strk20ProofDriver(
                RpcEndpoint(info, transport),
                info.network,
                { SystemClock.elapsedRealtime().toULong() },
            )
        },
        swept = {
            // Start the poll first: a screen that leaves cancels this callback at its next suspension.
            settlePrivacy()
            refreshPrivacy()
            refreshBalances()
        },
    )
}

/**
 * Relays a shadow account sweep ([Strk20ShadowSweepInterface]) from [first] until it needs the
 * person (`Review`) or ends, under [Strk20ProofDriver.spend]'s terms: the shadow read and the private-balance read
 * on its endpoint, relay bodies only inside the gateway, `RelayExecute` posted once under
 * `NonCancellable`. Any throw cancels the sweep; one that abandons a dispatched write is
 * `OutcomeUnknown`, never a refusal.
 */
suspend fun Strk20ProofDriver.sweep(
    sweep: Strk20ShadowSweepInterface,
    first: Strk20ShadowSweepStep,
): Strk20ShadowSweepStep {
    var step = first
    val failure =
        runCatching {
            while (true) {
                val reply =
                    when (val current = step) {
                        is Strk20ShadowSweepStep.Review, is Strk20ShadowSweepStep.Submitted,
                        Strk20ShadowSweepStep.OutcomeUnknown, is Strk20ShadowSweepStep.Failed,
                        -> {
                            return current
                        }

                        is Strk20ShadowSweepStep.ShadowRead -> {
                            kotlin.coroutines.coroutineContext.ensureActive()
                            val replies = shadowRead(current.requests, current.delayMs, endpoint)
                            step = withContext(Dispatchers.Default) { sweep.answerShadowRead(replies) }
                            continue
                        }

                        is Strk20ShadowSweepStep.BalanceRead -> {
                            kotlin.coroutines.coroutineContext.ensureActive()
                            answer(current.step, current.deadlineMs)
                        }

                        is Strk20ShadowSweepStep.Prepare -> {
                            kotlin.coroutines.coroutineContext.ensureActive()
                            answer(current.step) ?: throw Strk20ProofException.Refused()
                        }

                        is Strk20ShadowSweepStep.RelayQuote -> {
                            kotlin.coroutines.coroutineContext.ensureActive()
                            val request = current.request
                            post(
                                request.id,
                                request.url,
                                request.body,
                                request.deadlineMs,
                                request.maxResponseBytes,
                            )
                        }

                        is Strk20ShadowSweepStep.RelayExecute -> {
                            // Handed off: never abandoned on cancel, so the core gets its reply.
                            val request = current.request
                            withContext(NonCancellable) {
                                post(
                                    request.id,
                                    request.url,
                                    request.body,
                                    request.deadlineMs,
                                    request.maxResponseBytes,
                                )
                            }
                        }
                    }
                step = withContext(Dispatchers.Default + NonCancellable) { sweep.advance(reply) }
            }
        }.exceptionOrNull()
    if (sweep.cancel() && failure !is CancellationException) return Strk20ShadowSweepStep.OutcomeUnknown
    throw checkNotNull(failure)
}

// ponytail: sent one after another; the extension sends a batch (at most 4) together. Race them if
// the scan ever feels slow.

/**
 * One shadow read batch (a balance read's or a sweep's) on [endpoint] after its [delayMs] pause. A
 * failed POST is left out; the core judges a missing reply.
 */
suspend fun shadowRead(
    requests: List<RpcRequest>,
    delayMs: ULong,
    endpoint: RpcEndpoint,
): List<RpcResponse> {
    if (delayMs > 0uL) delay(delayMs.toLong())
    return requests.mapNotNull { request ->
        kotlin.coroutines.coroutineContext.ensureActive()
        (endpoint.exchange(request.id, request.body, bindsChain = false, write = false) as? StepReply.Rpc)
            ?.let { RpcResponse(request.id, it.body) }
    }
}
