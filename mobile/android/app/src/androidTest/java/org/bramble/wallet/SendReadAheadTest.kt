package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.bramble.core.NetworkId
import org.bramble.core.RpcPurpose
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.StepReply
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.supportedNetworks
import org.bramble.wallet.send.RpcEndpoint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.TimeUnit

/**
 * The reads a plan offers ahead (`TransferPlan.readAhead`) are posted beside its step, to the
 * endpoint that proved the chain and to no other. Twin of the iOS `SendReadAheadTests`.
 */
@RunWith(AndroidJUnit4::class)
class SendReadAheadTest {
    private val sepolia = supportedNetworks().first { it.network == NetworkId.SEPOLIA }

    private fun request(
        id: ULong,
        body: String = "read",
    ) = RpcRequest(id, body, 1_024u)

    /** Answers the chain id everywhere but at [wrongChain], and any other read with its URL. */
    private fun answer(
        url: String,
        body: String,
        wrongChain: String? = null,
    ): String {
        if (body.contains("fails")) throw IOException("unreachable")
        if (!body.contains("starknet_chainId")) return url
        val chain = if (url == wrongChain) "0x534e5f4d41494e" else "0x534e5f5345504f4c4941"
        return """{"jsonrpc":"2.0","id":1,"result":"$chain"}"""
    }

    @Test
    fun onlyTheProvenEndpointAnswers() =
        runBlocking {
            val endpoint =
                RpcEndpoint(sepolia) { url, body, _ -> answer("$url", body, wrongChain = sepolia.rpcUrls[0]) }
            val reads = endpoint.read(1u, rpcChainIdRequest(1u), RpcPurpose.CHAIN_ID, listOf(request(2u)))
            assertTrue(reads.reply is StepReply.Rpc)
            assertEquals(listOf(RpcResponse(2u, sepolia.rpcUrls[1])), reads.ahead)
            assertEquals(sepolia.rpcUrls[1], endpoint.endpoint.toString())
        }

    @Test
    fun readsOverlapAndSkipAFailure() =
        runBlocking {
            // Four posts must be in flight at once, or the barrier times out and every one fails.
            val together = CyclicBarrier(4)
            val endpoint =
                RpcEndpoint(sepolia) { url, body, _ ->
                    if (!body.contains("starknet_chainId")) together.await(10, TimeUnit.SECONDS)
                    answer("$url", body)
                }
            endpoint.exchange(1u, rpcChainIdRequest(1u), RpcPurpose.CHAIN_ID, false)
            val ahead = listOf(request(3u), request(4u, "fails"), request(5u))
            val reads = endpoint.read(2u, "step", RpcPurpose.NONCE, ahead)
            assertTrue(reads.reply is StepReply.Rpc)
            assertEquals(listOf<ULong>(3u, 5u), reads.ahead.map { it.id })
        }
}
