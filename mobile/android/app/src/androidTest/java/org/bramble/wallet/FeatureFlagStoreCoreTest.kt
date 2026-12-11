package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.bramble.core.FeatureFlags
import org.bramble.core.HttpOutcome
import org.bramble.core.NetworkId
import org.bramble.wallet.portfolio.PortfolioTransport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/**
 * The flag store over the real core, as the iOS `FeatureFlagStoreTests`: the core decides what is
 * fetched, and a failed fetch leaves the bundled defaults (swap visible). No network: the
 * transport is a stub.
 */
@RunWith(AndroidJUnit4::class)
class FeatureFlagStoreCoreTest {
    private fun flags(): FeatureFlags {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, UUID.randomUUID().toString()).apply { mkdirs() }
        return FeatureFlags(dir.absolutePath)
    }

    @Test
    fun foregroundAsksOnceAtATime() =
        runBlocking {
            val held = CompletableDeferred<HttpOutcome>()
            val asked = mutableListOf<String>()
            val transport =
                PortfolioTransport {
                    asked += it.url
                    held.await()
                }
            val store = FeatureFlagStore(flags(), transport, { NOW }, this)
            store.foreground()
            yield()
            assertEquals(listOf("https://flags.bramble.fi/v1/production.json"), asked)
            // A second trigger while the first is outstanding: the core hands out nothing.
            store.refresh()
            assertEquals(1, asked.size)
            held.complete(HttpOutcome(0u, null, null, false))
            yield()
            store.background()
            assertTrue(store.enabled(FeatureFlagStore.SWAP, NetworkId.MAINNET))
        }

    private companion object {
        const val NOW = 1_800_000_000_000.0
    }
}
