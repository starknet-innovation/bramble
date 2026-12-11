package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.NetworkId
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A presented multisig's invoke has no screen yet: declined on arrival, as the STRK20 cards. */
class UnshownCardTest {
    private fun invoke(threshold: UInt?) =
        DappCard.Invoke("a", "0x1", NetworkId.MAINNET, emptyList(), emptyList(), threshold)

    @Test
    fun multisigInvokeDeclined() {
        assertTrue(isUnshown(invoke(2u)))
        assertTrue(isUnshown(invoke(1u)))
        assertFalse(isUnshown(invoke(null)))
    }
}
