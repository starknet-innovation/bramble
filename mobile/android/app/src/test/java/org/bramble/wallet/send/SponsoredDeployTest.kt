package org.bramble.wallet.send

import kotlinx.coroutines.runBlocking
import org.bramble.core.DeploySponsorship
import org.bramble.core.HttpMethod
import org.bramble.core.HttpOutcome
import org.bramble.core.HttpRequest
import org.bramble.core.SponsoredDeployReply
import org.bramble.core.SponsoredDeployStep
import org.bramble.core.SponsoredDeploymentInterface
import org.bramble.wallet.portfolio.PortfolioTransport
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The sponsored deploy's host loop (`driveSponsoredDeploy`), twin of the iOS DeployFlowModelTests'
 * scripted offers: reads go to the plan's endpoint, the sponsor's requests only to its route, and
 * the loop hands back the core's offer or ending without ever cancelling it.
 */
class SponsoredDeployTest {
    private class ScriptedOffer(
        vararg steps: SponsoredDeployStep,
    ) : SponsoredDeploymentInterface {
        private val script = steps.toMutableList()
        val replies = mutableListOf<SponsoredDeployReply>()
        var cancels = 0

        override fun advance(reply: SponsoredDeployReply): SponsoredDeployStep {
            replies += reply
            return script.removeFirstOrNull() ?: SponsoredDeployStep.Failed("unexpected reply")
        }

        override fun cancel() {
            cancels += 1
        }
    }

    private val requested = mutableListOf<String>()
    private val http =
        PortfolioTransport { request ->
            requested += request.url
            HttpOutcome(200u, null, ByteArray(0), false)
        }
    private val reads = mutableListOf<ULong>()
    private val read: suspend (ULong, String) -> String = { id, _ ->
        reads += id
        """{"result":"0x0"}"""
    }

    private fun request(url: String) = HttpRequest(HttpMethod.POST, url, emptyList(), "{}", 1024u, 1000u)

    @Test
    fun offerReadsChainThenSponsor() =
        runBlocking {
            val offer =
                ScriptedOffer(
                    SponsoredDeployStep.Rpc(7u, "{}"),
                    SponsoredDeployStep.Http(request(SPONSORED_DEPLOY_ROUTE + "sepolia")),
                    SponsoredDeployStep.Offer(DeploySponsorship.AVAILABLE, "Starknet Foundation"),
                )
            val step = driveSponsoredDeploy(offer, SponsoredDeployReply.Start, read, http)
            assertEquals(SponsoredDeployStep.Offer(DeploySponsorship.AVAILABLE, "Starknet Foundation"), step)
            assertEquals(listOf(7uL), reads)
            assertEquals(listOf(SPONSORED_DEPLOY_ROUTE + "sepolia"), requested)
            assertEquals(SponsoredDeployReply.Rpc(7u, """{"result":"0x0"}"""), offer.replies[1])
            assertEquals(0, offer.cancels)
        }

    @Test
    fun confirmRunsToTheSubmission() =
        runBlocking {
            val offer =
                ScriptedOffer(
                    SponsoredDeployStep.Http(request(SPONSORED_DEPLOY_ROUTE + "sepolia")),
                    SponsoredDeployStep.Submitted("0x123"),
                )
            val step = driveSponsoredDeploy(offer, SponsoredDeployReply.Confirm(1u), read, http)
            assertEquals(SponsoredDeployStep.Submitted("0x123"), step)
            assertTrue(offer.replies.first() is SponsoredDeployReply.Confirm)
            assertEquals(0, offer.cancels)
        }

    @Test
    fun endingsComeBackAsIs() =
        runBlocking {
            val endings =
                listOf(
                    SponsoredDeployStep.Declined,
                    SponsoredDeployStep.OutcomeUnknown(null),
                    SponsoredDeployStep.Failed(SendCopy.failureDeploymentInProgress),
                )
            for (ending in endings) {
                val step = driveSponsoredDeploy(ScriptedOffer(ending), SponsoredDeployReply.Start, read, http)
                assertEquals(ending, step)
            }
        }

    @Test
    fun offRouteRequestIsNeverSent() =
        runBlocking {
            val offer =
                ScriptedOffer(
                    SponsoredDeployStep.Http(request("https://evil.example/api/sponsored-deploy/sepolia")),
                    SponsoredDeployStep.Offer(DeploySponsorship.NONE, "Starknet Foundation"),
                )
            driveSponsoredDeploy(offer, SponsoredDeployReply.Start, read, http)
            assertTrue(requested.isEmpty())
            assertEquals(SponsoredDeployReply.Http(HttpOutcome(0u, null, null, false)), offer.replies[1])
        }

    @Test
    fun unknownStatusReadsAsWritten() {
        val unknown = "Couldn't confirm whether this account is deployed. Check your connection and try again."
        assertEquals(unknown, sponsoredDeployFailure(SponsoredDeployStep.Failed(unknown)))
        assertEquals(SendCopy.deployFailed, sponsoredDeployFailure(SponsoredDeployStep.Failed("unexpected reply")))
    }

    @Test
    fun routeRulesMatchProofDriver() {
        assertTrue(sponsoredDeployAllowed("https://wallet.nodes.starknet.org/api/sponsored-deploy/sepolia"))
        listOf(
            "http://wallet.nodes.starknet.org/api/sponsored-deploy/sepolia",
            "https://wallet.nodes.starknet.org/api/sponsored-shield/sepolia",
            "https://wallet.nodes.starknet.org/api/sponsored-deploy/../x",
            "https://wallet.nodes.starknet.org/api/sponsored-deploy/sepolia?x=1",
        ).forEach { assertFalse(it, sponsoredDeployAllowed(it)) }
    }
}
