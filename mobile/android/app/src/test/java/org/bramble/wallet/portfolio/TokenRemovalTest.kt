package org.bramble.wallet.portfolio

import org.bramble.core.CoreException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * `removeToken`'s outcome: a removal refreshes the token list and shows nothing, the core's
 * refusal of a built-in token is shown in its own words without touching the list, and any other
 * failure reads as the extension's "Couldn't remove that token". The JVM suite has no native
 * core, so the removal and the core's `redactEndpoints` are stood in for; iOS
 * `PortfolioStoreTests` runs the real core.
 */
class TokenRemovalTest {
    @Test
    fun removalRefreshesTheList() {
        var refreshed = 0
        assertNull(removeOutcome({}, { refreshed += 1 }) { it })
        assertEquals(1, refreshed)
    }

    @Test
    fun builtInRefusalIsShown() {
        var refreshed = 0
        val refusal = CoreException.InvalidInput("Built-in tokens can't be removed")
        val refused = removeOutcome({ throw refusal }, { refreshed += 1 }) { it }
        assertEquals("Built-in tokens can't be removed", refused)
        assertEquals(0, refreshed)
    }

    @Test
    fun otherFailuresUseFallback() {
        val failed = removeOutcome({ throw CoreException.Storage("write preferences") }, {}) { it }
        assertEquals("Couldn't remove that token", failed)
    }
}
