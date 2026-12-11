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
 *
 * With an [owner] it also answers a private send or unshield, twin of the iOS fixture's
 * `registered` scenario: the owner's real pool key (so the core takes it as registered), any
 * other address as registered elsewhere, a private STRK note that pays the pool fee, and the
 * paymaster's quote and execute.
 */
class Strk20Node(
    private val base: FixtureNode,
    /** Whether the pool already holds this wallet's own key for the account. */
    private val registered: Boolean = false,
    /** The registered account whose private balance a spend reads; null for a proof session. */
    private val owner: String? = null,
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
                url.endsWith("/paymaster") -> 200 to relayed(JSONObject(String(body)))
                url.endsWith("/v1/sync/preflight_check") && owner != null -> 200 to PREFLIGHT.toByteArray()
                owner != null -> 200 to INCOMING.toByteArray()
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
                    calldata == null || calldata.length() == 0 -> POOL_FEE

                    owner != null -> if (canonical(calldata.getString(0)) == canonical(owner)) OWN_POOL_KEY else "0x456"

                    // The core compares the pool's key with its own before anything else (wallet-core
                    // v0.15.0, audit A5): any other key is another wallet's.
                    registered -> OWN_POOL_KEY

                    else -> "0x0"
                },
            ),
        )
    }

    /** The paymaster: a quote whose fee withdrawal is the pool fee in STRK, or an execute's hash. */
    private fun relayed(request: JSONObject): ByteArray {
        val result =
            if (request.optString("method") == "paymaster_executeTransaction") {
                JSONObject().put("transaction_hash", "0xabc")
            } else {
                val fee =
                    JSONObject()
                        .put("estimated_fee_in_strk", "0x1")
                        .put("gas_token_price_in_strk", "0x2")
                        .put("suggested_max_fee_in_strk", "0x3")
                val withdraw =
                    JSONObject()
                        .put("amount", POOL_FEE)
                        .put("recipient", "0x789")
                        .put("token", STRK)
                        .put("type", "withdraw")
                JSONObject()
                    .put("type", "apply_action")
                    .put("parameters", request.optJSONObject("params")?.opt("parameters") ?: JSONObject())
                    .put("fee", fee)
                    .put("fee_action", withdraw)
            }
        return JSONObject()
            .put(
                "jsonrpc",
                "2.0",
            ).put("id", request.get("id"))
            .put("result", result)
            .toString()
            .toByteArray()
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

        /** The pool fee the node reads (6 STRK), which the relay's fee withdrawal equals. */
        const val POOL_FEE = "0x53444835ec580000"
        const val STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d"
        const val SENDER = "0x3fa78c2861131190760b151f3ee110f473940eca3fec8cc423ecc307b5241a3"

        /**
         * The published parity phrase's first Mainnet account's STRK20 key in the pool, derived
         * with wallet-core's `testing::strk20_viewing_public_key` (v0.12.0), as the iOS fixture.
         */
        const val OWN_POOL_KEY = "0x486e390c5f5acfc53d256ea63b101dcf165af422bdc56bb5ea829ee1507a459"
        const val PREFLIGHT =
            """{"block_ref":"0x1","sender_registered":true,"channel_exists":false,"subchannel_exists":false}"""

        /** Incoming discovery: one channel and a 20 STRK note. */
        const val INCOMING =
            """{"block_ref":"0x1","channels":[{"channel_key":"0x77","sender_addr":"$SENDER"}],""" +
                """"subchannels":[],"notes":[{"sender_addr":"$SENDER","token":"$STRK","index":1,""" +
                """"note_id":"0x2","amount":"20000000000000000000","salt":"1","block_number":7}],""" +
                """"cursor":{"channel_discovery_complete":true}}"""
        const val OUTGOING =
            """{"block_ref":7000,"channels":[],"subchannels":[],""" +
                """"cursor":{"channel_discovery_complete":true,"total_n_channels":0}}"""

        fun canonical(felt: String): String = felt.lowercase().removePrefix("0x").trimStart('0')
    }
}
