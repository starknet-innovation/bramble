package org.bramble.wallet.portfolio

import kotlinx.coroutines.runBlocking
import org.bramble.core.RelayRefreshStep
import org.bramble.core.RelaySignatureRefreshInterface
import org.bramble.core.RelaySignatureRow
import org.bramble.core.RelaySignatureStatus
import org.bramble.core.RpcReply
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The "Signed for relay" read loop ([relayRefreshLoop]): every request the core asks for is
 * answered, a failed POST with an empty body, and a lock mid-read leaves the reads unanswered. The
 * JVM suite has no native core, so the store's cache read and lock reset are covered by iOS
 * `RelaySignatureTests`, which runs the real store.
 */
class RelaySignatureTest {
    /** A scripted refresh: its first reads, then one step per answer, recording each. */
    private class FakeRefresh(
        private val first: List<RpcRequest>,
        steps: List<RelayRefreshStep>,
    ) : RelaySignatureRefreshInterface {
        private val pending = steps.toMutableList()
        val answers = mutableListOf<List<RpcResponse>>()

        override fun requests() = first

        override fun answer(responses: List<RpcResponse>): RelayRefreshStep {
            answers += responses
            return pending.removeAt(0)
        }
    }

    private fun request(id: Int) = RpcRequest(id.toULong(), "{\"id\":$id}", 1_024uL)

    private fun row(hash: String) =
        RelaySignatureRow(
            hash,
            "https://app.example",
            RelaySignatureStatus.NONCE_USED,
            true,
            1u,
            0uL,
            null,
            "Nonce used on chain",
            "",
            "",
            "",
            "",
            "Signed for https://app.example. Nonce used on chain",
        )

    /** Answers `ok-<id>` with 200 except for [failed] ids, which come back unanswered (status 0). */
    private fun replies(
        batch: List<RpcRequest>,
        failed: Set<Int> = emptySet(),
    ) = batch.map { RpcReply(it.id, if (it.id.toInt() in failed) 0u else 200u, "ok-${it.id}") }

    @Test
    fun everyReadIsAnswered() =
        runBlocking {
            val refresh =
                FakeRefresh(
                    listOf(request(1), request(2)),
                    listOf(RelayRefreshStep.Read(listOf(request(3))), RelayRefreshStep.Done(listOf(row("0xb")))),
                )
            val rows = relayRefreshLoop(refresh, { replies(it, failed = setOf(2)) }) { true }
            assertEquals(listOf("0xb"), rows?.map { it.messageHash })
            assertEquals(
                listOf(
                    listOf(RpcResponse(1uL, "ok-1"), RpcResponse(2uL, "")),
                    listOf(RpcResponse(3uL, "ok-3")),
                ),
                refresh.answers,
            )
        }

    @Test
    fun noEndpointAnswersEmpty() =
        runBlocking {
            val refresh = FakeRefresh(listOf(request(1), request(2)), listOf(RelayRefreshStep.Done(emptyList())))
            assertEquals(emptyList<RelaySignatureRow>(), relayRefreshLoop(refresh, { null }) { true })
            assertEquals(listOf(listOf(RpcResponse(1uL, ""), RpcResponse(2uL, ""))), refresh.answers)
        }

    @Test
    fun readLandingAfterLockIsDropped() =
        runBlocking {
            val refresh = FakeRefresh(listOf(request(1)), listOf(RelayRefreshStep.Done(listOf(row("0xb")))))
            var posted = 0
            val rows =
                relayRefreshLoop(refresh, {
                    posted += 1
                    replies(it)
                }) { false }
            assertNull(rows)
            assertEquals(1, posted)
            assertTrue(refresh.answers.isEmpty())
        }
}
