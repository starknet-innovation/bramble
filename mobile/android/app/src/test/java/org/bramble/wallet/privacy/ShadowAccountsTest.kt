package org.bramble.wallet.privacy

import org.bramble.core.Strk20ShadowScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Settings › Shadow accounts, twin of the iOS `ShadowAccountsTests`: the row's gate and the nonce
 * and other-anonymizer lines. The real-core record is covered on iOS (a JVM test has no core).
 */
class ShadowAccountsTest {
    private fun scope(
        current: Boolean,
        nonces: List<String> = emptyList(),
    ) = Strk20ShadowScope("https://app.example.com", "checkout", "0xabc", current, nonces)

    @Test
    fun theRowNeedsARecordOrAWrite() {
        assertFalse(ShadowAccounts.shown(null, anyWrite = false))
        assertFalse(ShadowAccounts.shown(emptyList(), anyWrite = false))
        assertTrue(ShadowAccounts.shown(listOf(scope(current = true)), anyWrite = false))
        assertTrue(ShadowAccounts.shown(emptyList(), anyWrite = true))
    }

    @Test
    fun noncesAndOtherAnonymizer() {
        assertEquals("#1, #255", ShadowAccounts.nonces(scope(current = true, nonces = listOf("0x1", "0xff"))))
        assertEquals(
            "Recorded under another anonymizer, 0xabc. This wallet cannot reach it on the current one.",
            ShadowAccounts.otherAnonymizer(scope(current = false)),
        )
    }
}
