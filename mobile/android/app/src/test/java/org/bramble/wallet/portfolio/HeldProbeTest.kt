package org.bramble.wallet.portfolio

import kotlinx.coroutines.runBlocking
import org.bramble.core.NetworkId
import org.bramble.core.TokenBalance
import org.bramble.core.TokenConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * `heldProbe`, the curated held-token probe after a live balance read: nothing is read unless due,
 * a failed read records no probe and tracks nothing, and only the tokens the core tracked (never a
 * removed one) are merged. The JVM suite has no native core, so the core's due/ran/track are stood
 * in for; iOS `PortfolioStoreTests` runs the real core.
 */
class HeldProbeTest {
    private fun balance(symbol: String) =
        TokenBalance(TokenConfig("id-$symbol", NetworkId.MAINNET, "0x$symbol", symbol, symbol, 6u), "1", "1")

    @Test
    fun notDueReadsNothing() =
        runBlocking {
            var reads = 0
            val read = {
                reads += 1
                listOf(balance("a"))
            }
            val held = heldProbe(false, read, {}, { error("not tracked") })
            assertTrue(held.isEmpty())
            assertEquals(0, reads)
        }

    @Test
    fun failedReadRecordsNoProbe() =
        runBlocking {
            var ran = 0
            val held = heldProbe(true, { null }, { ran += 1 }, { error("not tracked") })
            assertTrue(held.isEmpty())
            assertEquals(0, ran)
        }

    @Test
    fun onlyTrackedTokensAreMerged() =
        runBlocking {
            var ran = 0
            var asked = emptyList<String>()
            val usdc = balance("usdc")
            val removed = balance("removed")
            val held =
                heldProbe(true, { listOf(usdc, removed) }, { ran += 1 }) {
                    asked = it
                    listOf(usdc.token)
                }
            assertEquals(1, ran)
            assertEquals(listOf("0xusdc", "0xremoved"), asked)
            assertEquals(listOf(usdc), held)
        }
}
