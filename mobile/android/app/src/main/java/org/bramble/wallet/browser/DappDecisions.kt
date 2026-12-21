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
import org.bramble.wallet.ledger.DeviceSigning
import org.bramble.wallet.ledger.LedgerSigner
import org.bramble.wallet.send.RpcEndpoint

/** Drives the network, token and transaction decisions through the core session on the main thread. */
internal class DappDecisions(
    private val session: DappSession,
    private val core: WalletCore,
    private val rpc: RpcPost,
    private val now: () -> Double,
    private val finish: (List<DappSettled>) -> List<Settled>,
    private val reload: () -> Unit,
    private val signer: DeviceSigning? = null,
) {
    var invoking by mutableStateOf<Card?>(null)
        private set

    /** True while a confirmed plan is submitting, so a page that leaves cannot close its receipt. */
    var submitting = false

    /**
     * The card being signed: the core no longer lists it, but it stays first (and its sheet up,
     * under the Ledger's) until the signature settles, and a second Sign does nothing.
     */
    var signing: Card? = null
        private set

    /** The device the card being signed is on, once it asked for one. */
    private var ledger: DeviceSigning? = null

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

    /**
     * Starts the batch; the plan still needs a fee review and a separate confirmation. A multisig's
     * card keeps its sheet whatever the core answers, so its outcome is shown.
     */
    fun invoke(
        card: Card,
        feeBalance: String?,
    ): DappInvokeStart =
        session.approveInvoke(card.id, feeBalance, now()).also { start ->
            if (start is DappInvokeStart.Plan || multisigThreshold(card.kind) != null) invoking = card
            reload()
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

    /** Closes the device sheet when the requesting page leaves or its signature settles. */
    fun closeSigning() {
        signing = null
        ledger?.finish()
        ledger = null
    }

    /**
     * The person approved signing [card] with the account it was reviewed for. A Ready or Braavos
     * account's live state is read first, each read posted to one endpoint that proved the card's
     * chain (a failed post is passed on empty, which the core refuses); the core then signs or
     * refuses. A Ledger account signs on its device through the same sheet a send uses, with the
     * account the card was reviewed for as the signer; the person's cancel there refuses the page.
     * Every APDU comes from the core and goes back to it unread.
     */
    suspend fun sign(card: Card): List<Settled> {
        val sign = card.sign?.takeIf { signing == null } ?: return emptyList()
        signing = card
        val account = runCatching { core.allAccountRecords() }.getOrNull()?.firstOrNull { it.id == sign.accountId }
        var endpoint: RpcEndpoint? = null
        // The signer is chosen once, at the first device step, and kept for the whole signature.
        val device = {
            ledger ?: (signer ?: checkNotNull(LedgerSigner.shared) { "no Ledger signer" }).also { ledger = it }
        }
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

                    is DappSignStep.Device -> {
                        session.answerDevice(card.id, device().exchange(step.apdu, account))
                    }

                    is DappSignStep.DeviceRetry -> {
                        if (device().refused(step.reason, account)) {
                            session.retrySignDevice(card.id)
                        } else {
                            session.cancelSignDevice(card.id)
                        }
                    }

                    is DappSignStep.Settled -> {
                        // A page that left mid-signature already closed this signature; a newer
                        // card's signature and sheet are not this loop's to end.
                        if (signing?.id == card.id) {
                            closeSigning()
                        }
                        return finish(step.settled)
                    }
                }
        }
    }
}

/**
 * The device's [reply] to [approvalId]'s last APDU; null (the person cancelled on the sheet, or the
 * wallet locked) cancels, which refuses the page.
 */
private fun DappSession.answerDevice(
    approvalId: String,
    reply: StepReply?,
): DappSignStep =
    when (reply) {
        is StepReply.Device -> answerSignDevice(approvalId, reply.reply)
        is StepReply.DeviceFailure -> signDeviceTransportFailure(approvalId, reply.failure)
        else -> cancelSignDevice(approvalId)
    }
