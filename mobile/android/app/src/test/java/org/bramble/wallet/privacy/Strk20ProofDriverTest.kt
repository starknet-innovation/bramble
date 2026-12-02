package org.bramble.wallet.privacy

import kotlinx.coroutines.runBlocking
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.PrivacyReply
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofPurpose
import org.bramble.core.Strk20ProofSessionInterface
import org.bramble.core.Strk20ProofStep
import org.bramble.wallet.send.RpcEndpoint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The STRK20 proof host's refusals, twin of the iOS `Strk20ProofDriverTests` (no core needed). */
class Strk20ProofDriverTest {
    private val gateway = "https://wallet.nodes.starknet.org/api/strk20/"

    @Test
    fun gatewayIsDiscoveryDirectory() {
        assertEquals(gateway, strk20Gateway("https://wallet.nodes.starknet.org/api/strk20/discovery"))
        assertNull(strk20Gateway("http://wallet.nodes.starknet.org/api/strk20/discovery"))
    }

    @Test
    fun onlyTheGatewayGetsBodies() {
        listOf("prover", "discovery/v1/sync/outgoing_state", "paymaster").forEach {
            assertTrue(it, strk20Allowed(gateway + it, gateway))
        }
        listOf(
            "https://wallet.nodes.starknet.org/api/strk20-evil/prover",
            "https://wallet.nodes.starknet.org.evil.example/api/strk20/prover",
            "http://wallet.nodes.starknet.org/api/strk20/prover",
            "https://user@wallet.nodes.starknet.org/api/strk20/prover",
            "https://wallet.nodes.starknet.org/api/strk20/prover?to=elsewhere",
            "https://wallet.nodes.starknet.org/api/strk20/../rpc",
        ).forEach { assertFalse(it, strk20Allowed(it, gateway)) }
        assertFalse(strk20Allowed(gateway + "prover", null))
    }

    @Test
    fun debugSwitchOpensTwoWrites() {
        val core = PrivacyCapabilities(false, false, false, false)
        assertEquals(core, PrivacyWrites.withOverride(core, false))
        assertEquals(PrivacyCapabilities(true, true, false, false), PrivacyWrites.withOverride(core, true))
    }

    @Test
    fun foreignPostIsWipedUnsent() {
        val body = """{"viewing_key":"0x1"}""".toByteArray()
        val session = ScriptedSession("https://evil.example/prover", body)
        var posts = 0
        val driver =
            Strk20ProofDriver(
                RpcEndpoint(NETWORK) { _, _, _ -> error("no RPC") },
                NetworkId.MAINNET,
                clock = { 1uL },
                privacy = { _, _, _, _ -> (200 to ByteArray(0)).also { posts += 1 } },
                gateway = gateway,
            )
        try {
            runBlocking { driver.prepare(session) }
            fail("the scripted session refuses after one reply")
        } catch (expected: Strk20ProofException) {
            assertTrue(session.cancelled)
        }
        assertEquals(0, posts)
        assertTrue(session.replies.last() is PrivacyReply.TransportFailure)
        assertTrue("the body the step handed over is zeroed", body.all { it == 0.toByte() })
    }

    @Test
    fun sponsorQuoteIsWipedUnsent() {
        val body = """{"caller":"0x1"}""".toByteArray()
        val session = ScriptedSession(gateway + "paymaster", body, Strk20ProofPurpose.SPONSOR_QUOTE)
        var posts = 0
        val driver =
            Strk20ProofDriver(
                RpcEndpoint(NETWORK) { _, _, _ -> error("no RPC") },
                NetworkId.MAINNET,
                clock = { 1uL },
                privacy = { _, _, _, _ -> (200 to ByteArray(0)).also { posts += 1 } },
                gateway = gateway,
            )
        try {
            runBlocking { driver.prepare(session) }
            fail("the scripted session refuses after one reply")
        } catch (expected: Strk20ProofException) {
            assertTrue(session.cancelled)
        }
        assertEquals("the sponsor is never asked", 0, posts)
        assertTrue(session.replies.last() is PrivacyReply.TransportFailure)
        assertTrue(body.all { it == 0.toByte() })
    }

    /** Asks for one `Post`, records the reply, then refuses. */
    private class ScriptedSession(
        private val url: String,
        private val body: ByteArray,
        private val purpose: Strk20ProofPurpose = Strk20ProofPurpose.PROVE,
    ) : Strk20ProofSessionInterface {
        val replies = mutableListOf<PrivacyReply>()
        var cancelled = false

        override fun advance(reply: PrivacyReply): Strk20ProofStep {
            replies += reply
            if (replies.size > 1) throw Strk20ProofException.ServiceUnavailable()
            return Strk20ProofStep.Post(1uL, url, body, purpose, ULong.MAX_VALUE, MAX_BYTES)
        }

        override fun answerSponsorQuote(
            reply: PrivacyReply,
            unixMs: ULong,
        ): Strk20ProofStep = error("the host never answers a sponsor quote")

        override fun cancel() {
            cancelled = true
        }

        override fun progress(): Strk20Progress? = null
    }

    private companion object {
        const val MAX_BYTES = 1_024uL
        val NETWORK = NetworkInfo(NetworkId.MAINNET, "0x534e5f4d41494e", "", "Mainnet", emptyList(), emptyList())
    }
}
