package org.bramble.wallet.browser

import org.bramble.core.DappReply
import org.bramble.core.DappSession
import org.bramble.core.DappSettled
import org.bramble.core.DappWatchNftStep
import org.bramble.core.WalletCore
import org.bramble.wallet.browser.DappRequestSink.Card
import org.bramble.wallet.browser.DappRequestSink.Settled
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.nft.NftWatchEndpoint
import org.bramble.wallet.portfolio.PortfolioReads

/** Drives an NFT watch through the browser's existing core session and reply routes. */
internal class NftWatchDecision(
    private val session: DappSession,
    private val core: WalletCore,
    private val endpoints: PortfolioReads,
    private val now: () -> Double,
    private val finish: (List<DappSettled>) -> List<Settled>,
    private val reload: () -> Unit,
) {
    /** Runs the watch after its card leaves the queue UI. Core settles or ignores late replies. */
    suspend fun approve(
        card: Card,
        accountId: String,
        onSaved: () -> Unit,
    ): List<Settled> {
        var step = session.approveWatchNft(card.id, accountId, now())
        reload()
        var cursor: NftWatchEndpoint? = null
        while (step is DappWatchNftStep.Read) {
            val bound = cursor ?: NftWatchEndpoint(endpointNetwork(step.network, core).rpcUrls).also { cursor = it }
            if (step.nextEndpoint) bound.advance()
            val reply = bound.send(step.request, step.network, endpoints)
            step = session.answerWatchNftRead(card.id, reply, bound.hasNext)
        }
        val settled = (step as? DappWatchNftStep.Settled)?.settled.orEmpty()
        if (settled.any { it.reply == DappReply.Result("true") }) onSaved()
        return finish(settled) + finish(session.settleExpired())
    }
}
