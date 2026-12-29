package org.bramble.wallet.browser

import kotlinx.coroutines.runBlocking
import org.bramble.core.DappCard
import org.bramble.core.DappReply
import org.bramble.core.DappSettled
import org.bramble.core.DappStrk20Reply
import org.bramble.core.DappStrk20Step
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyReply
import org.bramble.core.Strk20InvokeFee
import org.bramble.core.Strk20RelayRequest
import org.bramble.wallet.privacy.Strk20ProofDriver
import org.bramble.wallet.send.RpcEndpoint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The approved STRK20 card's host loop over a scripted session (no core): relay bodies only inside
 * the gateway and zeroed, the relay write posted once, Deny before a write cancels and answers the
 * page, and a write in flight cannot be closed.
 */
class DappStrk20DecisionsTest {
    private val gateway = "https://wallet.nodes.starknet.org/api/strk20/"
    private val network = NetworkInfo(NetworkId.MAINNET, "0x534e5f4d41494e", "", "Mainnet", emptyList(), emptyList())
    private val card =
        DappRequestSink.Card(
            "approval",
            "https://app.example.com",
            false,
            emptyList(),
            DappCard.Strk20Invoke(
                "acct",
                "0x1",
                NetworkId.MAINNET,
                listOf("Pool call to 0x2 with calldata []"),
                false,
                null,
            ),
        )
    private val fee = Strk20InvokeFee("0x3", "0x4", "5", 0uL)

    private val posts = mutableListOf<String>()
    private val replies = mutableListOf<DappStrk20Reply>()
    private var cancels = 0
    private val delivered = mutableListOf<DappRequestSink.Settled>()

    private fun relay(
        id: ULong,
        url: String,
        body: ByteArray = """{"relay":1}""".toByteArray(),
    ) = Strk20RelayRequest(id, url, body, 1_000uL, 1_000uL)

    private fun settled(reply: DappReply) = DappStrk20Step.Settled(listOf(DappSettled(7uL, reply)))

    private fun decisions(
        script: (DappStrk20Reply) -> DappStrk20Step,
        first: DappStrk20Step,
    ) = DappStrk20Decisions(
        DappStrk20Decisions.Strk20Calls(
            { _, _ -> first },
            { _, reply ->
                replies += reply
                script(reply)
            },
            { _ ->
                cancels += 1
                settled(DappReply.Error(113, "The user refused the operation", null))
            },
        ),
        { list -> list.map { DappRequestSink.Settled(it.requestId, it.reply.toString()) } },
        { 0.0 },
        {
            Strk20ProofDriver(
                RpcEndpoint(network) { _, _, _ -> error("no RPC") },
                NetworkId.MAINNET,
                clock = { 1uL },
                privacy = { url, _, _, _ -> (200 to "{}".toByteArray()).also { posts += url } },
                gateway = gateway,
            )
        },
        unixMs = { 42uL },
    )

    @Test
    fun invokeQuotesReviewsRelaysOnce() {
        val quoteBody = """{"quote":1}""".toByteArray()
        var stepIndex = 0
        val flow =
            decisions({
                stepIndex += 1
                when (stepIndex) {
                    1 -> DappStrk20Step.InvokeFeeReview(fee)
                    2 -> DappStrk20Step.InvokeExecute(relay(2uL, gateway + "paymaster"))
                    else -> settled(DappReply.Result("""{"transaction_hash":"0x9"}"""))
                }
            }, DappStrk20Step.InvokeQuote(relay(1uL, gateway + "paymaster", quoteBody)))
        runBlocking { flow.approve(card, this) { delivered += it } }
        assertEquals(Strk20Stage.InvokeFee(fee), flow.stage)
        assertTrue("the quote body is zeroed", quoteBody.all { it == 0.toByte() })
        runBlocking { flow.confirm(this) }
        assertEquals(DappStrk20Reply.ConfirmInvoke(42uL), replies[1])
        assertEquals(listOf(gateway + "paymaster", gateway + "paymaster"), posts)
        assertNull("a settled result closes the sheet", flow.active)
        assertEquals(1, delivered.size)
        assertEquals(0, cancels)
    }

    @Test
    fun foreignRelayNeverPosted() {
        val flow =
            decisions(
                { settled(DappReply.Error(163, "The wallet request failed", null)) },
                DappStrk20Step.InvokeQuote(relay(1uL, "https://evil.example/paymaster")),
            )
        runBlocking { flow.approve(card, this) { delivered += it } }
        assertTrue(posts.isEmpty())
        assertTrue((replies.single() as DappStrk20Reply.Privacy).reply is PrivacyReply.TransportFailure)
        assertEquals(Strk20Stage.Failed, flow.stage)
        assertEquals(1, delivered.size)
    }

    @Test
    fun denyOnReviewCancels() {
        val flow = decisions({ error("no advance") }, DappStrk20Step.InvokeFeeReview(fee))
        runBlocking { flow.approve(card, this) { delivered += it } }
        flow.close()
        assertEquals(1, cancels)
        assertEquals(1, delivered.size)
        assertNull(flow.active)
    }

    @Test
    fun foreignNetworkStepRefused() {
        val flow =
            decisions(
                { error("no advance") },
                DappStrk20Step.Prepare(
                    NetworkId.SEPOLIA,
                    org.bramble.core.Strk20ProofStep
                        .Wait(0uL),
                ),
            )
        runBlocking { flow.approve(card, this) { delivered += it } }
        assertEquals(1, cancels)
        assertTrue(replies.isEmpty())
    }

    @Test
    fun writeInFlightCannotClose() {
        lateinit var flow: DappStrk20Decisions
        flow =
            decisions({
                // The relay write's reply is going back to the core: a close now is ignored.
                flow.close()
                DappStrk20Step.InvokeOutcomeUnknown(listOf(DappSettled(7uL, DappReply.Error(163, "x", null))))
            }, DappStrk20Step.InvokeExecute(relay(2uL, gateway + "paymaster")))
        runBlocking { flow.approve(card, this) { delivered += it } }
        assertEquals(0, cancels)
        assertEquals(Strk20Stage.Unknown, flow.stage)
        assertEquals(1, posts.size)
    }
}
