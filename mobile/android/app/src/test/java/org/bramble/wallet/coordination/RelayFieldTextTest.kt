package org.bramble.wallet.coordination

import org.bramble.core.RelayPolicy
import org.junit.Assert.assertEquals
import org.junit.Test

/** The relay field ([relayFieldText]) shows the saved custom relay and empties on the reviewed defaults. */
class RelayFieldTextTest {
    private fun policy(
        custom: Boolean,
        vararg urls: String,
    ) = RelayPolicy(urls.toList(), 1000u, 1000u, custom)

    @Test
    fun customRelayPrefillsTheField() {
        assertEquals("wss://relay.example", relayFieldText(policy(true, "wss://relay.example")))
    }

    @Test
    fun defaultsLeaveTheFieldEmpty() {
        assertEquals("", relayFieldText(policy(false, "wss://a.example", "wss://b.example")))
        assertEquals("", relayFieldText(null))
    }
}
