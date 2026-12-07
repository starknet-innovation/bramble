package org.bramble.wallet.privacy

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ServerSocket
import kotlin.concurrent.thread

/** A privacy post against a node that accepts and never answers: the deadline and a cancel both end it. */
class PrivacyHttpsPostTest {
    private fun silentServer(): ServerSocket =
        ServerSocket(0).also { server ->
            thread(isDaemon = true) { runCatching { while (true) server.accept() } }
        }

    @Test
    fun deadlineEndsExchange() {
        silentServer().use { server ->
            val started = System.nanoTime()
            val failed =
                runCatching {
                    runBlocking {
                        privacyHttpsPost(
                            "https://127.0.0.1:${server.localPort}/",
                            ByteArray(1),
                            DEADLINE_MS,
                            1,
                        )
                    }
                }
            assertTrue(failed.isFailure)
            assertTrue((System.nanoTime() - started) / NANOS_PER_MS < DEADLINE_MS + SLACK_MS)
        }
    }

    @Test
    fun cancelAbandonsExchange() {
        silentServer().use { server ->
            val started = System.nanoTime()
            runBlocking {
                val post =
                    async {
                        runCatching {
                            privacyHttpsPost(
                                "https://127.0.0.1:${server.localPort}/",
                                ByteArray(1),
                                LONG_MS,
                                1,
                            )
                        }
                    }
                delay(DEADLINE_MS.toLong())
                post.cancel()
                post.join()
            }
            assertTrue((System.nanoTime() - started) / NANOS_PER_MS < DEADLINE_MS + SLACK_MS)
        }
    }

    private companion object {
        const val DEADLINE_MS = 300
        const val LONG_MS = 60_000
        const val SLACK_MS = 2_000
        const val NANOS_PER_MS = 1_000_000L
    }
}
