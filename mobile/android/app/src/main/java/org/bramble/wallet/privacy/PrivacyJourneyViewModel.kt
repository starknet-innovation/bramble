package org.bramble.wallet.privacy

import androidx.lifecycle.ViewModel
import org.bramble.wallet.WalletStore

/**
 * What token detail handed the privacy journey, held in the journey's Navigation 3 entry so a
 * configuration change keeps it: the private [spend] its Unshield opened, or the token its Shield
 * asked for ([shieldToken]). Never a secret: the spend holds the public form and the core's
 * session handle; the viewing key stays in the core.
 *
 * A lock closes the spend in the same frame through [org.bramble.wallet.SessionGuard.onEnd]: the
 * entry's ViewModelStore is only marked for clearing while its entry is composed, so [onCleared]
 * alone would close it a frame late. A pop closes it through [onCleared]. A confirmed spend keeps
 * settling on the store's scope either way. Main-thread only.
 */
class PrivacyJourneyViewModel(
    store: WalletStore,
    token: String?,
    unshield: Boolean,
) : ViewModel() {
    /** The spend on screen, or null for the shield and activation journey. */
    var spend: Strk20Spend? =
        token
            ?.takeIf { unshield }
            ?.let(store::makeSpend)
            ?.takeIf { PrivacyWrites.capabilities.canUnshield }
        private set

    /**
     * The token to shield; null shields STRK. A spend that cannot open (a token this network does
     * not bundle) ends on the shield's blocker for the same token, never on a STRK shield.
     */
    val shieldToken: String? = token.takeIf { spend == null }

    private val sessionEnd = store.session.onEnd(::closeSpend)

    private fun closeSpend() {
        spend?.close()
        spend = null
    }

    override fun onCleared() {
        sessionEnd.close()
        closeSpend()
    }
}
