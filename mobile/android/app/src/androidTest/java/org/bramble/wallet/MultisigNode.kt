package org.bramble.wallet

import org.bramble.core.argentSignerGuid
import org.bramble.wallet.coordination.ChainPost
import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import java.util.concurrent.atomic.AtomicInteger

/**
 * A fake node for one multisig: its authority, the recorded nonce and fee estimate, no known
 * transaction hashes until [landed] (then every status read answers accepted on L2), and the
 * recorded acceptance of the one write, which it counts.
 */
internal class MultisigNode(
    account: JSONObject,
    proposal: JSONObject,
) : ChainPost,
    RpcPost {
    private val classHash = account.getString("classHash")
    private val config = account.getJSONObject("currentConfig")
    private val guids =
        config.getJSONArray("signerPublicKeys").let { keys ->
            (0 until keys.length()).map { argentSignerGuid(keys.getString(it)) }
        }
    private val estimate = recorded(proposal, "prepare", "starknet_estimateFee")
    private val accepted = recorded(proposal, "submit", "starknet_addInvokeTransaction")

    @Volatile var nonce = "0x5"

    /** The threshold the chain reports; changing it moves the signers away from any intent. */
    @Volatile var threshold = config.getInt("threshold")

    @Volatile var landed = false

    /** The node refuses the next writes' signed fee, as a sequencer does once gas prices rose. */
    @Volatile var refuseFee = false

    /** The wallet gateway's pre-forward code (a 403) for the next writes, or null to accept them. */
    @Volatile var gatewayRefusal: String? = null

    /** Added to the recorded estimate's L2 gas consumed. */
    @Volatile var gasBump = 0
    val writes = AtomicInteger()

    private fun recorded(
        proposal: JSONObject,
        phase: String,
        method: String,
    ): Any {
        val lines = proposal.getJSONArray(phase)
        return (0 until lines.length())
            .map { JSONObject(lines.getString(it)) }
            .first { it.getString("method") == method }
            .getJSONObject("reply")
            .get("result")
    }

    override fun post(
        url: URL,
        body: String,
        maxBytes: Int,
    ): String = post(url, body, false)

    override fun post(
        url: URL,
        body: String,
        write: Boolean,
    ): String {
        val request = JSONObject(body)
        val id = request.getLong("id")
        val selector =
            request.optJSONObject("params")?.optJSONObject("request")?.optString("entry_point_selector") ?: ""
        val refusal = gatewayRefusal
        if (request.getString("method") == "starknet_addInvokeTransaction" && refusal != null) {
            check(write)
            writes.incrementAndGet()
            throw RefusedWriteException(HTTP_FORBIDDEN, """{"error":"$refusal"}""")
        }
        if (request.getString("method") == "starknet_addInvokeTransaction" && refuseFee) {
            check(write)
            writes.incrementAndGet()
            return """{"jsonrpc":"2.0","id":$id,"error":$FEE_REFUSED}"""
        }
        val result = answer(request.getString("method"), selector, write)
        return result?.let { JSONObject(mapOf("jsonrpc" to "2.0", "id" to id, "result" to it)).toString() }
            ?: """{"jsonrpc":"2.0","id":$id,"error":$NOT_FOUND}"""
    }

    /** The result for [method], or null for a hash this node does not know. */
    private fun answer(
        method: String,
        selector: String,
        write: Boolean,
    ): Any? =
        when (method) {
            "starknet_chainId" -> "0x534e5f5345504f4c4941"
            "starknet_blockHashAndNumber" -> JSONObject(mapOf("block_hash" to "0x1", "block_number" to 1))
            "starknet_getClassHashAt" -> classHash
            "starknet_call" -> callResult(selector)
            "starknet_getNonce" -> nonce
            "starknet_estimateFee" -> bumped()
            "starknet_getTransactionStatus" -> ACCEPTED.takeIf { landed }
            "starknet_addInvokeTransaction" -> accepted.also { check(write) }.also { writes.incrementAndGet() }
            else -> null
        }

    private fun bumped(): Any {
        val rows = (estimate as? JSONArray)?.takeIf { gasBump != 0 } ?: return estimate
        val copy = JSONArray(rows.toString())
        val row = copy.getJSONObject(0)
        val consumed = row.getString("l2_gas_consumed").removePrefix("0x").toLong(16)
        row.put("l2_gas_consumed", "0x" + (consumed + gasBump).toString(16))
        return copy
    }

    private fun callResult(selector: String): JSONArray =
        if (selector.startsWith("0x1753")) {
            JSONArray(listOf("0x" + threshold.toString(16)))
        } else {
            JSONArray(listOf("0x" + guids.size.toString(16)) + guids)
        }

    private companion object {
        /** `TXN_HASH_NOT_FOUND`, the answer to every hash lookup. */
        const val NOT_FOUND = """{"code":29,"message":"Transaction hash not found"}"""

        /** A sequencer's refusal of a signed fee below the current gas price. */
        const val FEE_REFUSED =
            """{"code":55,"message":"Account validation failed","data":"Max L2 gas price (0x1) is """ +
                """lower than the actual gas price: 0x2"}"""

        /** The status the gateway sends `screening_denied` and `address_not_allowed` on. */
        const val HTTP_FORBIDDEN = 403

        /** A landed transaction's status. */
        val ACCEPTED = JSONObject(mapOf("finality_status" to "ACCEPTED_ON_L2", "execution_status" to "SUCCEEDED"))
    }
}
