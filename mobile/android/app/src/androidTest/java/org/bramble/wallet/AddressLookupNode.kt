package org.bramble.wallet

import org.bramble.core.NetworkInfo
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.json.JSONArray
import org.json.JSONObject
import java.util.Collections

/**
 * A scripted JSON-RPC node for "find by address" (`extension-address-import.jsonl`, its `find`
 * block, answered as wallet-core's `address_import_parity.rs` does), twin of the iOS
 * `AddressLookupNode`: one deployed account at [address], whose owner each endpoint may answer
 * differently ([owners] by URL), and every other contract not deployed. It records which bodies
 * reached which endpoint, so a test can prove where the primary and witness rounds went.
 *
 * It answers every send from the first URL it is given, so it bypasses the live transport's
 * endpoint fallback: a test proves which source a round was addressed to, not that fallback stays
 * inside `primaryRpcUrls()`. [beforeNextSend] runs once as the next send arrives (a restart).
 */
class AddressLookupNode(
    private val address: String,
    private val classHash: String,
    private val owners: (String) -> String,
) : RpcTransport {
    /** One body as the node received it. */
    data class Post(
        val url: String,
        val method: String,
        val selector: String?,
    )

    /** Every body received, in order. */
    val posts: MutableList<Post> = Collections.synchronizedList(mutableListOf())

    /** Runs once, as the next send arrives and before it is answered. */
    @Volatile
    var beforeNextSend: (() -> Unit)? = null

    override suspend fun send(
        requests: List<RpcRequest>,
        network: NetworkInfo,
    ): List<RpcResponse> {
        beforeNextSend?.also { beforeNextSend = null }?.invoke()
        // The first endpoint answers, as the live transport's first proven endpoint does.
        val url = network.rpcUrls.first()
        return requests.map { request -> RpcResponse(request.id, answer(url, JSONObject(request.body))) }
    }

    private fun answer(
        url: String,
        sent: JSONObject,
    ): String {
        val method = sent.getString("method")
        val params = sent.optJSONObject("params")
        val selector = params?.optJSONObject("request")?.optString("entry_point_selector")
        posts += Post(url, method, selector)
        val body = JSONObject().put("jsonrpc", "2.0").put("id", sent.get("id"))
        when (method) {
            "starknet_chainId" -> {
                body.put("result", "0x534e5f4d41494e")
            }

            "starknet_blockHashAndNumber" -> {
                body.put("result", JSONObject().put("block_hash", "0x4b1c").put("block_number", BLOCK))
            }

            "starknet_getClassHashAt" -> {
                if (params?.optString("contract_address") == address) {
                    body.put("result", classHash)
                } else {
                    body.put("error", JSONObject().put("code", NOT_FOUND).put("message", "Contract not found"))
                }
            }

            "starknet_call" -> {
                body.put("result", JSONArray().put(if (selector == GET_OWNER) owners(url) else "0x0"))
            }

            else -> {
                error("unexpected $method")
            }
        }
        return body.toString()
    }

    companion object {
        const val GET_OWNER = "0x3ee0bfaf5b124501fef19bbd1312e71f6966d186c42eeb91d1bff729b91d1d4"
        const val GET_GUARDIAN = "0x24fd89f2d8a7798e705aa5361f39154ca43e03721c05188285138f16018955d"
        private const val BLOCK = 812_345
        private const val NOT_FOUND = 20
    }
}
