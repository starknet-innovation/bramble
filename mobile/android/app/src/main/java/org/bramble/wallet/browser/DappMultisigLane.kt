package org.bramble.wallet.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.bramble.core.CoreException
import org.bramble.core.DappInvokeStart
import org.bramble.core.DappSession
import org.bramble.core.DappSettled
import org.bramble.core.MultisigAuthorityRead
import org.bramble.core.NetworkId
import org.bramble.core.SendException
import org.bramble.core.WalletCore
import org.bramble.wallet.RpcPost
import org.bramble.wallet.browser.DappRequestSink.Card
import org.bramble.wallet.browser.DappRequestSink.Settled
import org.bramble.wallet.coordination.ChainPost
import org.bramble.wallet.coordination.readAuthority
import org.bramble.wallet.coordination.runPlan
import org.bramble.wallet.endpointNetwork

/**
 * A presented multisig (wallet-core `docs/dapp-host.md`, "A presented multisig"), as iOS
 * `DappRequestSink+Multisig`: which account sites see, and a threshold-above-1 card's proposal. The
 * core gates, reviews and stores every step; this only moves the bytes it asks for and never signs.
 * Main thread only, like the sink that owns it.
 */
internal class DappMultisigLane(
    private val session: DappSession,
    private val core: WalletCore,
    private val page: DappPageAccounts,
    private val rpc: RpcPost,
    private val chain: ChainPost,
    private val finish: (List<DappSettled>) -> List<Settled>,
) {
    /** A threshold-above-1 proposal's page answer, and whether the proposal was stored. */
    data class Proposed(
        val settled: List<Settled>,
        val saved: Boolean,
    )

    /** The account sites see ([readPresented]): the active one, a saved multisig, or none. */
    var presented by mutableStateOf<DappPresented>(DappPresented.Active)
        private set

    init {
        readPresented()
    }

    /**
     * Re-reads which account sites see. A selection file that exists but cannot be opened is
     * [DappPresented.Unreadable]: sites then see no account until the person clears it ([present]).
     */
    fun readPresented() {
        presented =
            try {
                core.selectedMultisig()?.let(DappPresented::Multisig) ?: DappPresented.Active
            } catch (ignored: CoreException.Storage) {
                DappPresented.Unreadable
            } catch (ignored: CoreException) {
                // Locked: sites see nothing anyway, and the core refuses them on its own.
                DappPresented.Active
            }
    }

    /**
     * Presents [multisigId] to sites, or the active account again when null (which also replaces a
     * selection file that cannot be opened). Throws the core's refusal (locked, an unknown id).
     */
    fun present(
        multisigId: String?,
        shown: NetworkId,
    ) {
        try {
            core.setSelectedMultisig(multisigId)
        } finally {
            walletChanged(shown)
        }
    }

    /** After any wallet change sites can see: re-reads the presented account, then the page's accounts. */
    fun walletChanged(shown: NetworkId) {
        readPresented()
        page.refresh(shown)
    }

    /**
     * Above threshold 1, after `DappDecisions.invoke` returned `MultisigRead`: runs the authority
     * [read] on [network], then the proposal the core hands back, which stores the calls for the
     * other signers and signs and sends nothing. Returns the page's answer ("Multisig proposal
     * saved. It was not submitted.", or the core's refusal). Once started it runs to the end even if
     * its caller is cancelled, so the core never keeps the card in flight with its page unanswered.
     */
    suspend fun propose(
        card: Card,
        read: MultisigAuthorityRead,
        network: NetworkId,
    ): Proposed = withContext(NonCancellable) { proposeNow(card, read, network) }

    private suspend fun proposeNow(
        card: Card,
        read: MultisigAuthorityRead,
        network: NetworkId,
    ): Proposed {
        val info = endpointNetwork(network, core)
        // ponytail: the core hands over one read object, so only the first reachable endpoint runs it.
        readAuthority(info, chain) { read }
        return when (val start = session.proposeInvoke(card.id, read)) {
            is DappInvokeStart.Settled -> {
                Proposed(finish(start.settled), false)
            }

            // ponytail: `signerAccountId` is not offered here; the person co-signs from the multisig's
            // pending list. Follow-up: offer it on the card (`multisigIntentRead`, then
            // `signMultisigIntent`, or `signMultisigIntentOnDevice` for a Ledger member).
            is DappInvokeStart.MultisigProposal -> {
                try {
                    runPlan(info, rpc) { start.proposal.advance(it) }
                } catch (ignored: CoreException) {
                    // Closed below, so the page is answered.
                } catch (ignored: SendException) {
                    // Closed below, so the page is answered.
                }
                val saved = start.proposal.intent() != null
                // Ended short of storing it: closed, so the page is answered rather than left waiting.
                if (!saved) start.proposal.cancel()
                Proposed(finish(session.settleInvoke(card.id)), saved)
            }

            is DappInvokeStart.Plan, is DappInvokeStart.MultisigRead -> {
                Proposed(emptyList(), false)
            }
        }
    }
}
