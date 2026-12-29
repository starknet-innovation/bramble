package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyCapabilities
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Declined on arrival: a STRK20 card that needs a write the build does not offer. A disclosure or a
 * shadow commitment writes nothing, and a presented multisig's invoke has its card, so both are shown.
 */
class UnshownCardTest {
    private val off = PrivacyCapabilities(false, false, false, false)
    private val on = PrivacyCapabilities(true, true, true, true)

    private val register = DappCard.Strk20Register("a", "0x1", NetworkId.MAINNET)
    private val balances = DappCard.Strk20Balances("a", "0x1", NetworkId.MAINNET, emptyList())
    private val shadow = DappCard.Strk20ShadowCommitment("a", "0x1", NetworkId.MAINNET, "Market", null, "0x2")
    private val private = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, listOf("Pool call"), false, null)

    private fun invoke(threshold: UInt?) =
        DappCard.Invoke("a", "0x1", NetworkId.MAINNET, emptyList(), emptyList(), threshold)

    @Test
    fun multisigInvokeShown() {
        assertFalse(isUnshown(invoke(2u)) { off })
        assertFalse(isUnshown(invoke(1u)) { off })
        assertFalse(isUnshown(invoke(null)) { off })
    }

    @Test
    fun writesFollowCapabilities() {
        assertTrue(isUnshown(register) { off })
        assertTrue(isUnshown(private) { off })
        assertFalse(isUnshown(register) { on })
        assertFalse(isUnshown(private) { on })
        // Only the matching capability counts.
        assertTrue(isUnshown(register) { on.copy(canRegister = false) })
        assertTrue(isUnshown(private) { on.copy(canSendPrivately = false) })
    }

    @Test
    fun readsShownWithWritesOff() {
        assertFalse(isUnshown(balances) { off })
        assertFalse(isUnshown(shadow) { off })
    }
}
