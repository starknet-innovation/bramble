package org.bramble.wallet.coordination

import org.bramble.core.CoreException
import org.bramble.core.PrivacyCapabilities
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A co-owner's relay invites, twin of the iOS `MultisigStrk20InvitesTests` rules: Sign and Share
 * follow `canShield` alone, the sign result line, and the core's invite refusals reading the generic
 * line. The invite's title and lines are the core's own text, so nothing here restates them; the
 * core calls are covered on iOS (a real core) and in wallet-core.
 */
class MultisigStrk20InvitesTest {
    private val none =
        PrivacyCapabilities(canRegister = false, canShield = false, canSendPrivately = false, canUnshield = false)

    @Test
    fun invitesFollowCanShield() {
        assertTrue(strk20InvitesWrite(none.copy(canShield = true)))
        assertFalse(strk20InvitesWrite(none.copy(canRegister = true, canSendPrivately = true, canUnshield = true)))
    }

    @Test
    fun signedLineCountsTheThreshold() {
        assertEquals("You signed. Waiting for co-owners.", strk20SignedLine(1u, 2u))
        assertEquals("You signed.", strk20SignedLine(2u, 2u))
    }

    @Test
    fun refusalsReadTheGenericLine() {
        listOf(
            "STRK20 relay invite not found",
            "invalid STRK20 relay invite",
            "STRK20 relay invite conflict",
            "STRK20 relay invite is too large to share",
        ).forEach {
            assertEquals(MultisigSetupCopy.strk20PrepareFailed, describeStrk20Refusal(CoreException.InvalidInput(it)))
        }
    }
}
