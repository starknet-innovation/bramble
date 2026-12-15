package org.bramble.wallet.privacy

import kotlinx.coroutines.runBlocking
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.PrivacyReply
import org.bramble.core.Strk20CallSetPreparationInterface
import org.bramble.core.Strk20Progress
import org.bramble.core.Strk20ProofException
import org.bramble.core.Strk20ProofPurpose
import org.bramble.core.Strk20ProofRefreshInterface
import org.bramble.core.Strk20ProofSessionInterface
import org.bramble.core.Strk20ProofStep
import org.bramble.core.Strk20RelaySubmissionInterface
import org.bramble.core.Strk20SpendStep
import org.bramble.core.Strk20SponsoredShieldPlanInterface
import org.bramble.core.Strk20SponsoredShieldReply
import org.bramble.core.Strk20SponsoredShieldReview
import org.bramble.core.Strk20SponsoredShieldStep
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
    fun debugSwitchOpensEveryWrite() {
        val core = PrivacyCapabilities(false, false, false, false)
        assertEquals(core, PrivacyWrites.withOverride(core, false))
        assertEquals(PrivacyCapabilities(true, true, true, true), PrivacyWrites.withOverride(core, true))
    }

    @Test
    fun callSetEndsAtItsProof() {
        val driver =
            Strk20ProofDriver(
                RpcEndpoint(NETWORK) { _, _, _ -> error("no RPC") },
                NetworkId.MAINNET,
                clock = { 1uL },
                privacy = { _, _, _, _ -> error("no post") },
                gateway = gateway,
            )
        val proved = StubCallSet(mutableListOf(Strk20ProofStep.Wait(0uL), Strk20ProofStep.CallSetProved("a:0x1", 7uL)))
        assertTrue(runBlocking { driver.callSet(proved) } is Strk20ProofStep.CallSetProved)
        assertFalse(proved.cancelled)
        val refused = StubCallSet(mutableListOf(Strk20ProofStep.Wait(0uL)))
        try {
            runBlocking { driver.callSet(refused) }
            fail("the core refused")
        } catch (expected: Strk20ProofException) {
            assertTrue("a refusal releases the preparation's claim", refused.cancelled)
        }
    }

    /** A CallSet preparation answering [steps] in turn, then refusing. */
    private class StubCallSet(
        private val steps: MutableList<Strk20ProofStep>,
    ) : Strk20CallSetPreparationInterface {
        var cancelled = false

        override fun advance(reply: PrivacyReply): Strk20ProofStep =
            steps.removeFirstOrNull() ?: throw Strk20ProofException.Refused()

        override fun cancel() {
            cancelled = true
        }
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
    fun sponsorAskedWithWallClock() {
        val body = """{"caller":"0x1"}""".toByteArray()
        val session = ScriptedSession(SPONSOR, body, Strk20ProofPurpose.SPONSOR_QUOTE)
        var posts = 0
        val driver =
            Strk20ProofDriver(
                RpcEndpoint(NETWORK) { _, _, _ -> error("no RPC") },
                NetworkId.MAINNET,
                clock = { 1uL },
                privacy = { _, _, _, _ -> (200 to ByteArray(0)).also { posts += 1 } },
                gateway = gateway,
                unixMs = { 1_700_000_000_000uL },
            )
        try {
            runBlocking { driver.prepare(session) }
            fail("the scripted session refuses after one reply")
        } catch (expected: Strk20ProofException) {
            assertTrue(session.cancelled)
        }
        assertEquals("the sponsor once, then the prover", 2, posts)
        assertEquals("only the quote's answer uses answerSponsorQuote", 1, session.quotes)
        assertEquals("the quote's answer carries the wall clock", 1_700_000_000_000uL, session.quotedAt)
        assertTrue(session.replies.last() is PrivacyReply.Http)
        assertTrue(body.all { it == 0.toByte() })
    }

    @Test
    fun sponsorStaysOnGatewayHost() {
        assertTrue(strk20SponsorAllowed(SPONSOR, gateway))
        listOf(
            "https://wallet.nodes.starknet.org.evil.example/api/sponsored-shield/mainnet",
            "https://evil.example/api/sponsored-shield/mainnet",
            "https://wallet.nodes.starknet.org/api/strk20/prover",
            "http://wallet.nodes.starknet.org/api/sponsored-shield/mainnet",
            "https://user@wallet.nodes.starknet.org/api/sponsored-shield/mainnet",
            "https://wallet.nodes.starknet.org:8443/api/sponsored-shield/mainnet",
            "https://wallet.nodes.starknet.org/api/sponsored-shield/mainnet?to=elsewhere",
            "https://wallet.nodes.starknet.org/api/sponsored-shield/../../rpc",
        ).forEach { assertFalse(it, strk20SponsorAllowed(it, gateway)) }
        assertFalse(strk20SponsorAllowed(SPONSOR, null))
    }

    @Test
    fun sponsoredWritePostedOnce() {
        val plan = ScriptedSponsoredPlan(SPONSOR)
        var posts = 0
        val end =
            runBlocking {
                sponsorDriver { posts += 1 }.sponsored(plan, plan.advance(Strk20SponsoredShieldReply.Confirm))
            }
        assertEquals(Strk20SponsoredShieldStep.Submitted("0x777"), end)
        assertEquals("the write is posted once", 1, posts)
        assertEquals(Strk20SponsoredShieldReply.TransportFailure(7uL), plan.replies[1])
        assertTrue(plan.replies[2] is Strk20SponsoredShieldReply.Http)
        assertFalse(plan.cancelled)
    }

    @Test
    fun sponsoredOffHostNeverSent() {
        val plan = ScriptedSponsoredPlan("https://evil.example/api/sponsored-shield/mainnet")
        var posts = 0
        val end =
            runBlocking {
                sponsorDriver { posts += 1 }.sponsored(plan, plan.advance(Strk20SponsoredShieldReply.Confirm))
            }
        assertEquals(Strk20SponsoredShieldStep.OutcomeUnknown, end)
        assertEquals(0, posts)
        assertEquals(Strk20SponsoredShieldReply.TransportFailure(8uL), plan.replies.last())
    }

    @Test
    fun lateSponsoredThrowIsUnknown() {
        val plan = ScriptedSponsoredPlan(SPONSOR, failAfterExecute = true)
        var posts = 0
        val end =
            runBlocking {
                sponsorDriver { posts += 1 }.sponsored(plan, plan.advance(Strk20SponsoredShieldReply.Confirm))
            }
        assertEquals(Strk20SponsoredShieldStep.OutcomeUnknown, end)
        assertEquals(1, posts)
        assertTrue(plan.cancelled)
    }

    @Test
    fun earlySponsoredThrowRefuses() {
        val plan = ScriptedSponsoredPlan(SPONSOR, failAtCheck = true)
        var posts = 0
        val refused =
            runCatching {
                runBlocking {
                    sponsorDriver { posts += 1 }.sponsored(plan, plan.advance(Strk20SponsoredShieldReply.Confirm))
                }
            }.exceptionOrNull()
        assertTrue(refused is Strk20ProofException)
        assertEquals(0, posts)
        assertTrue(plan.cancelled)
    }

    @Test
    fun relayPostsOnceLateThrowUnknown() {
        val execute = Strk20SpendStep.RelayExecute(1uL, gateway + "paymaster", BODY, 10uL, MAX_BYTES)
        var posts = 0
        val sent = StubSubmission(mutableListOf(execute, Strk20SpendStep.Submitted("0xabc")))
        assertEquals(Strk20SpendStep.Submitted("0xabc"), runBlocking { sponsorDriver { posts += 1 }.submit(sent) })
        assertEquals("the write is posted once", 1, posts)
        // A refusal after the write was handed off may already be on chain.
        val lost = StubSubmission(mutableListOf(execute))
        assertEquals(Strk20SpendStep.OutcomeUnknown, runBlocking { sponsorDriver {}.submit(lost) })
        // A refusal before it is the core's.
        val refused = StubSubmission(mutableListOf(Strk20SpendStep.Proof(Strk20ProofStep.Wait(0uL))))
        assertTrue(
            runCatching { runBlocking { sponsorDriver {}.submit(refused) } }.exceptionOrNull() is Strk20ProofException,
        )
        // A single-signer spend the core says it settled is the core's refusal, posted or not.
        val settled = StubSubmission(mutableListOf())
        assertTrue(
            runCatching { runBlocking { sponsorDriver {}.relay(execute, settled::advance) { false } } }
                .exceptionOrNull() is Strk20ProofException,
        )
    }

    @Test
    fun refreshFreshUntilForgotten() {
        assertTrue(
            runBlocking { sponsorDriver {}.refresh(StubRefresh(mutableListOf(Strk20ProofStep.Wait(0uL)), null)) },
        )
        val expired = StubRefresh(mutableListOf(), Strk20ProofException.HeldProofExpired())
        assertTrue(
            runCatching { runBlocking { sponsorDriver {}.refresh(expired) } }.exceptionOrNull()
                is Strk20ProofException.HeldProofExpired,
        )
    }

    /** A relay submission answering [steps] in turn (after the start), then refusing. */
    private class StubSubmission(
        private val steps: MutableList<Strk20SpendStep>,
    ) : Strk20RelaySubmissionInterface {
        override fun advance(reply: PrivacyReply): Strk20SpendStep =
            steps.removeFirstOrNull() ?: throw Strk20ProofException.Refused()
    }

    /** A proof refresh asking [steps] in turn, then ending fresh ([end] null) or with [end]. */
    private class StubRefresh(
        private val steps: MutableList<Strk20ProofStep>,
        private val end: Strk20ProofException?,
    ) : Strk20ProofRefreshInterface {
        override fun advance(reply: PrivacyReply): Strk20ProofStep? = steps.removeFirstOrNull() ?: end?.let { throw it }
    }

    private fun sponsorDriver(posted: () -> Unit) =
        Strk20ProofDriver(
            RpcEndpoint(NETWORK) { _, _, _ -> error("no RPC") },
            NetworkId.MAINNET,
            clock = { 1uL },
            privacy = { _, _, _, _ -> (200 to ByteArray(0)).also { posted() } },
            gateway = gateway,
        )

    /** A confirmed sponsored plan: one check read, one execute, then the hash or an unknown outcome. */
    private class ScriptedSponsoredPlan(
        private val url: String,
        private val failAfterExecute: Boolean = false,
        private val failAtCheck: Boolean = false,
    ) : Strk20SponsoredShieldPlanInterface {
        val replies = mutableListOf<Strk20SponsoredShieldReply>()
        var cancelled = false

        override fun advance(reply: Strk20SponsoredShieldReply): Strk20SponsoredShieldStep {
            replies += reply
            if (failAtCheck && replies.size == 2) throw Strk20ProofException.Refused()
            if (failAfterExecute && replies.size == 3) throw Strk20ProofException.Refused()
            val check = Strk20ProofStep.Rpc(7uL, "{}", Strk20ProofPurpose.POOL_FEE, ULong.MAX_VALUE, 1uL)
            return when {
                replies.size == 1 -> Strk20SponsoredShieldStep.Check(check)
                replies.size == 2 -> Strk20SponsoredShieldStep.Execute(8uL, url, BODY, ULong.MAX_VALUE, MAX_BYTES)
                reply is Strk20SponsoredShieldReply.Http -> Strk20SponsoredShieldStep.Submitted("0x777")
                else -> Strk20SponsoredShieldStep.OutcomeUnknown
            }
        }

        override fun cancel() {
            cancelled = true
        }

        override fun review(): Strk20SponsoredShieldReview =
            Strk20SponsoredShieldReview("1", "STRK", "0x1", false, "Sponsor", "1", null, "0x2", 0uL, 1uL)
    }

    /** Asks for one `Post`, records the reply, then refuses. */
    private class ScriptedSession(
        private val url: String,
        private val body: ByteArray,
        private val purpose: Strk20ProofPurpose = Strk20ProofPurpose.PROVE,
    ) : Strk20ProofSessionInterface {
        val replies = mutableListOf<PrivacyReply>()
        var cancelled = false
        var quotedAt: ULong? = null
        var quotes = 0

        override fun advance(reply: PrivacyReply): Strk20ProofStep {
            replies += reply
            if (replies.size > 1) throw Strk20ProofException.ServiceUnavailable()
            return Strk20ProofStep.Post(1uL, url, body, purpose, ULong.MAX_VALUE, MAX_BYTES)
        }

        override fun answerSponsorQuote(
            reply: PrivacyReply,
            unixMs: ULong,
        ): Strk20ProofStep {
            // One more Post (the prover) whose reply must come back through advance; a second call
            // (a stuck quote flag) fails rather than loop forever.
            check(quotes == 0) { "the sponsor quote was answered twice" }
            quotes += 1
            quotedAt = unixMs
            replies += reply
            return Strk20ProofStep.Post(2uL, PROVER, ByteArray(0), Strk20ProofPurpose.PROVE, ULong.MAX_VALUE, MAX_BYTES)
        }

        override fun cancel() {
            cancelled = true
        }

        override fun progress(): Strk20Progress? = null
    }

    private companion object {
        const val MAX_BYTES = 1_024uL
        const val PROVER = "https://wallet.nodes.starknet.org/api/strk20/prover"
        val BODY = "{}".toByteArray()
        const val SPONSOR = "https://wallet.nodes.starknet.org/api/sponsored-shield/mainnet"
        val NETWORK = NetworkInfo(NetworkId.MAINNET, "0x534e5f4d41494e", "", "Mainnet", emptyList(), emptyList())
    }
}
