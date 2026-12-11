package org.bramble.wallet

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.bramble.core.FeatureFlagSnapshot
import org.bramble.core.FeatureFlagsInterface
import org.bramble.core.FlagSource
import org.bramble.core.HttpMethod
import org.bramble.core.HttpOutcome
import org.bramble.core.HttpRequest
import org.bramble.core.NetworkId
import org.bramble.wallet.portfolio.PortfolioTransport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The flag store moves bytes and reads snapshots back. The JVM cannot load the native core, so a
 * scripted core stands in: it hands out one request at a time, and reads swap off once it has
 * accepted a reply when [Scripted.kills]. The real core's throttle is covered by
 * `FeatureFlagStoreCoreTest` (instrumented) and the iOS `FeatureFlagStoreTests`.
 */
class FeatureFlagStoreTest {
    private class Scripted(
        val kills: Boolean,
    ) : FeatureFlagsInterface {
        var pending = false
        var killed = false

        override fun refresh(
            nowMs: Double,
            force: Boolean,
        ): HttpRequest? {
            if (pending) return null
            pending = true
            return HttpRequest(HttpMethod.GET, URL, emptyList(), null, MAX_BYTES, DEADLINE_MS)
        }

        override fun answer(
            outcome: HttpOutcome,
            nowMs: Double,
        ): String {
            pending = false
            val accepted = outcome.status == OK
            if (accepted && kills) killed = true
            return if (accepted) "accepted" else "unreachable"
        }

        override fun snapshot(
            chain: String?,
            version: String?,
            nowMs: Double,
        ) = FeatureFlagSnapshot(
            mapOf(FeatureFlagStore.SWAP to !killed),
            emptyList(),
            null,
            if (killed) FlagSource.REMOTE else FlagSource.BUNDLED,
        )
    }

    @Test
    fun killedHidesSwap() =
        runBlocking {
            val store = FeatureFlagStore(Scripted(kills = true), { reply(OK) }, { NOW }, this)
            assertTrue(store.enabled(FeatureFlagStore.SWAP, NetworkId.MAINNET))
            store.refresh()
            assertFalse(store.enabled(FeatureFlagStore.SWAP, NetworkId.MAINNET))
            assertFalse(store.enabled(FeatureFlagStore.SWAP, NetworkId.SEPOLIA))
        }

    @Test
    fun failedFetchKeepsSwapVisible() =
        runBlocking {
            val asked = mutableListOf<String>()
            val store =
                FeatureFlagStore(Scripted(kills = true), {
                    asked += it.url
                    reply(0u)
                }, { NOW }, this)
            store.refresh()
            assertEquals(listOf(URL), asked)
            assertTrue(store.enabled(FeatureFlagStore.SWAP, NetworkId.MAINNET))
        }

    @Test
    fun foregroundAsksOnceAtATime() =
        runBlocking {
            val held = CompletableDeferred<HttpOutcome>()
            var count = 0
            val transport =
                PortfolioTransport {
                    count += 1
                    held.await()
                }
            val core = Scripted(kills = false)
            val store = FeatureFlagStore(core, transport, { NOW }, this)
            store.foreground()
            yield()
            assertEquals(1, count)
            store.refresh()
            assertEquals(1, count)
            store.background()
            yield()
            // A fetch cut off by leaving the foreground is answered, so the next one is sent.
            assertFalse(core.pending)
            store.foreground()
            yield()
            assertEquals(2, count)
            store.background()
            assertTrue(held.complete(reply(0u)))
        }

    private companion object {
        const val URL = "https://flags.bramble.fi/v1/production.json"
        const val NOW = 1_800_000_000_000.0
        const val OK: UShort = 200u
        const val MAX_BYTES: ULong = 16_384u
        const val DEADLINE_MS: ULong = 10_000u

        fun reply(status: UShort) = HttpOutcome(status, null, if (status == OK) ByteArray(0) else null, false)
    }
}
