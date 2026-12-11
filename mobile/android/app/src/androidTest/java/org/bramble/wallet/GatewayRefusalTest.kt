package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.bramble.core.NetworkId
import org.bramble.core.RpcPurpose
import org.bramble.core.StepReply
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.supportedNetworks
import org.bramble.wallet.send.RpcEndpoint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A write's non-200 HTTP reply reaches the core as `StepReply.Rpc` with its status and the URL it
 * was posted to, so the core can read a gateway refusal or a 429 as "nothing was sent"; a read's
 * stays a transport failure. Twin of the iOS `SendFlowModelTests` gateway-refusal case.
 */
@RunWith(AndroidJUnit4::class)
class GatewayRefusalTest {
    private val refusal = """{"error":"address_not_allowed"}"""

    @Test
    fun refusedWriteCarriesStatus() =
        runBlocking {
            val sepolia = supportedNetworks().first { it.network == NetworkId.SEPOLIA }
            val node = FixtureNode(deployed = true)
            val endpoint =
                RpcEndpoint(sepolia) { url, body, write ->
                    if (write || body.contains("getNonce")) throw RefusedWriteException(403, refusal)
                    node.post(url, body, write)
                }
            assertTrue(endpoint.exchange(1u, rpcChainIdRequest(1u), RpcPurpose.CHAIN_ID, false) is StepReply.Rpc)
            val gateway = endpoint.endpoint.toString()
            assertEquals(sepolia.rpcUrls.first(), gateway)

            val write = endpoint.exchange(2u, "{}", RpcPurpose.ADD_INVOKE, true)
            assertEquals(StepReply.Rpc(2u, refusal, (write as StepReply.Rpc).nowMs, 403u, gateway), write)

            val read = endpoint.exchange(3u, """{"method":"starknet_getNonce"}""", RpcPurpose.NONCE, false)
            assertTrue("a read's HTTP status is not reported", read is StepReply.TransportFailure)
        }
}
