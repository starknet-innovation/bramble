package org.bramble.wallet

import org.bramble.wallet.privacy.Strk20Post
import org.json.JSONArray
import org.json.JSONObject
import java.net.URL

/**
 * Answers a STRK20 proof session (registration, shield) up to its review, twin of the STRK20
 * half of the iOS `FixturePrivacyTransport`: the proving-block and readiness reads, the pool's
 * registration key, fee and nonce, outgoing discovery, and a scripted prover reply the core
 * accepts (as wallet-core's `strk20_proof_session.rs` scripts it). Every other read goes to
 * [base], so the review quotes its fee offline; every write is refused there. Test-only.
 */
class Strk20Node(
    private val base: FixtureNode,
    /** Whether the pool already holds a key for the account. */
    private val registered: Boolean = false,
) : RpcPost {
    /** Bodies posted to the privacy gateway, by URL (copied: the driver zeroes its own). */
    val posts = mutableListOf<String>()

    /** The privacy gateway: outgoing discovery and the prover. */
    val privacy: Strk20Post =
        { url, body, _, _ ->
            synchronized(posts) { posts += url }
            when {
                url.endsWith("/prover") -> 200 to proved(JSONObject(String(body)))
                url.endsWith("/v1/sync/outgoing_state") -> 200 to OUTGOING.toByteArray()
                else -> 404 to ByteArray(0)
            }
        }

    override fun post(
        url: URL,
        body: String,
        write: Boolean,
    ): String {
        val request = JSONObject(body)
        val result = answer(request.getString("method"), request.optJSONObject("params") ?: JSONObject())
        val id = request.get("id")
        return result?.let {
            JSONObject()
                .put("jsonrpc", "2.0")
                .put("id", id)
                .put("result", it)
                .toString()
        }
            ?: base.post(url, body, write)
    }

    /** This node's answer, or null for a read [base] answers. */
    private fun answer(
        method: String,
        params: JSONObject,
    ): Any? =
        when (method) {
            "starknet_blockNumber" -> TIP
            "starknet_getClassHashAt" -> "0x123".takeIf { params.opt("block_id") is JSONObject }
            "starknet_getNonce" -> "0x2a".takeIf { isPool(params) }
            "starknet_call" -> call(params.getJSONObject("request"))
            else -> null
        }

    private fun isPool(params: JSONObject): Boolean = canonical(params.optString("contract_address")) == canonical(POOL)

    /** The pool's fee or registration key; null for any other contract. */
    private fun call(call: JSONObject): JSONArray? {
        if (!isPool(call)) return null
        val calldata = call.optJSONArray("calldata")
        return JSONArray(
            listOf(
                when {
                    calldata == null || calldata.length() == 0 -> "0x53444835ec580000"
                    registered -> "0x7"
                    else -> "0x0"
                },
            ),
        )
    }

    private fun proved(request: JSONObject): ByteArray {
        val message =
            JSONObject()
                .put("from_address", POOL)
                .put("payload", JSONArray(listOf("0x5ca1ab1e", "0x0")))
                .put("to_address", "0x0")
        val result =
            JSONObject()
                .put("l2_to_l1_messages", JSONArray().put(message))
                .put("proof", "cHJvb2Y=")
                .put("proof_facts", JSONArray(facts(request)))
        val reply = JSONObject().put("jsonrpc", "2.0").put("id", request.get("id")).put("result", result)
        return reply.toString().toByteArray()
    }

    /** Facts bound to the one pool message at the request's block, as wallet-core's `scripted_facts`. */
    private fun facts(request: JSONObject): List<String> {
        val block = request.optJSONObject("params")?.optJSONObject("block_id")?.optLong("block_number") ?: 0L
        return listOf(
            "0x50524f4f4632",
            "0x5649525455414c5f534e4f53",
            "0x1",
            "0x5649525455414c5f534e4f5330",
            "0x" + block.toString(HEX),
            "0x1",
            "0x1",
            "0x1",
            MESSAGE_COMMITMENT,
        )
    }

    private companion object {
        /** Poseidon of the one pool message (pool, zero address, payload length, payload). */
        const val HEX = 16
        const val MESSAGE_COMMITMENT = "0x4462a92c3096d0e33c571f8ddf57ddd407bd61f0d3280c554797c7f05b58863"

        /** The bundled Mainnet pool (`generated/privacy.json`). */
        const val POOL = "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a"
        const val TIP = 7_010
        const val OUTGOING =
            """{"block_ref":7000,"channels":[],"subchannels":[],""" +
                """"cursor":{"channel_discovery_complete":true,"total_n_channels":0}}"""

        fun canonical(felt: String): String = felt.lowercase().removePrefix("0x").trimStart('0')
    }
}
