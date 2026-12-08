package org.bramble.wallet.privacy

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The settle poll keeps the extension's schedule (`privacy-settle-poll.ts`). */
class PrivacySettleTest {
    @Test
    fun burstFromTheWrite() {
        assertEquals(500L, privacySettleDue(0, startMs = 0, nowMs = 0))
        assertEquals(1_500L, privacySettleDue(1, startMs = 0, nowMs = 1_000))
    }

    @Test
    fun tickAfterEachRead() {
        // However long a read took, the next waits 3 s from its end.
        assertEquals(23_000L, privacySettleDue(2, startMs = 0, nowMs = 20_000))
    }

    @Test
    fun endsAtTwoMinutes() {
        assertEquals(119_000L, privacySettleDue(9, startMs = 0, nowMs = 116_000))
        assertNull(privacySettleDue(9, startMs = 0, nowMs = 117_000))
    }
}
