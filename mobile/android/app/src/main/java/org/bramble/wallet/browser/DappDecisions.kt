package org.bramble.wallet.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.bramble.core.DappCard
import org.bramble.core.DappInvokeStart
import org.bramble.core.DappReply
import org.bramble.core.DappSession
import org.bramble.core.DappSettled
import org.bramble.core.DappSignStep
import org.bramble.core.RpcPurpose
import org.bramble.core.StepReply
import org.bramble.core.WalletCore
import org.bramble.wallet.RpcPost
import org.bramble.wallet.browser.DappRequestSink.Card
import org.bramble.wallet.browser.DappRequestSink.Settled
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.send.RpcEndpoint

/** Drives the network, token and transaction decisions through the core session on the main thread. */
internal class DappDecisions(
    private val session: DappSession,
    private val core: WalletCore,
    private val rpc: RpcPost,
    private val now: () -> Double,
    private val finish: (List<DappSettled>) -> List<Settled>,
    private val reload: () -> Unit,
) {
    var invoking by mutableStateOf<Card?>(null)
        private set

    /** True while a confirmed plan is submitting, so a page that leaves cannot close its receipt. */
    var submitting = false

    /** Applies the core's network decision and refreshes the queue, including reconnect cards. */
    fun switchChain(
        card: Card,
        onSuccess: () -> Unit,
    ): List<Settled> {
        val replies = session.approveSwitchChain(card.id, now())
        if (replies.any { it.reply == DappReply.Result("true") }) onSuccess()
        return finish(replies)
    }

    /** Tracks the reviewed token through the shared preferences and saves before replying. */
    fun watchAsset(
        card: Card,
        persist: () -> Unit,
    ): List<Settled> {
        val replies = session.approveWatchAsset(card.id, now())
        if ((card.kind as? DappCard.WatchAsset)?.alreadyTracked == false &&
            replies.any { it.reply == DappReply.Result("true") }
        ) {
            persist()
        }
        return finish(replies)
    }

    /** Starts the batch; the plan still needs a fee review and a separate confirmation. */
    fun invoke(
        card: Card,
        feeBalance: String?,
    ): DappInvokeStart =
        session.approveInvoke(card.id, feeBalance, now()).also { start ->
            if (start is DappInvokeStart.Plan) {
                invoking = card
                reload()
            }
        }

    /** Dismisses the invoke review or its receipt so the next queued card can open. */
    fun closeInvoke() {
        invoking = null
        submitting = false
    }

    /** Forwards a refusal returned directly by core, before any plan exists. */
    fun invokeRefused(start: DappInvokeStart.Settled): List<Settled> = finish(start.settled)

    /** Settles the page after the transfer plan accepts or closes. */
    fun settleInvoke(card: Card): List<Settled> = finish(session.settleInvoke(card.id))

    /**
     * The person approved signing [card] with the account it was reviewed for. A Ready or Braavos
     * account's live state is read first, each read posted to one endpoint that proved the card's
     * chain (a failed post is passed on empty, which the core refuses); the core then signs or
     * refuses. A Ledger account's device step is cancelled, so its request ends refused.
     */
    suspend fun sign(card: Card): List<Settled> {
        val sign = card.sign ?: return emptyList()
        var endpoint: RpcEndpoint? = null
        var step = session.approveSignTypedData(card.id, sign.accountId, now())
        while (true) {
            step =
                when (step) {
                    is DappSignStep.Read -> {
                        val bound = endpoint ?: RpcEndpoint(endpointNetwork(step.network, core), rpc)
                        endpoint = bound
                        // No purpose comes with the read, so the endpoint proves the chain with its own probe.
                        val reply = bound.exchange(step.id, step.body, RpcPurpose.ACCOUNT_SIGNER, false)
                        session.answerSignRead(card.id, step.id, (reply as? StepReply.Rpc)?.body.orEmpty())
                    }

                    // No Ledger signer on mobile yet: refuse rather than hang. P8 wires the device here.
                    is DappSignStep.Device, is DappSignStep.DeviceRetry -> {
                        session.cancelSignDevice(card.id)
                    }

                    is DappSignStep.Settled -> {
                        return finish(step.settled)
                    }
                }
        }
    }
}
