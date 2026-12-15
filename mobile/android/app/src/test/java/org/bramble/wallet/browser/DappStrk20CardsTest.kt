package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.NetworkId
import org.bramble.core.Strk20ShadowScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The STRK20 site cards' copy and close-only notices, in the extension's words. */
class DappStrk20CardsTest {
    private val origin = "https://app.example.com"

    private fun shadow(network: NetworkId = NetworkId.MAINNET) =
        DappCard.Strk20ShadowCommitment("acct", "0x1", network, "Market", "0x7", "0xabc")

    private fun scope(label: String) = Strk20ShadowScope(origin, label, "0xabc", true, emptyList())

    @Test
    fun balancesNameApprovedTokens() {
        val all = strk20Copy(DappCard.Strk20Balances("a", "0x1", NetworkId.MAINNET, emptyList()), origin)!!
        assertEquals(listOf("Share all private token balances"), all.lines)
        assertEquals(DappCopy.strk20BalancesHintAll, all.hint)

        val listed = strk20Copy(DappCard.Strk20Balances("a", "0x1", NetworkId.MAINNET, listOf("0xa", "0xb")), origin)!!
        assertEquals(listOf("Share private balances for 2 tokens", "Token 0xa", "Token 0xb"), listed.lines)
        assertEquals(DappCopy.strk20BalancesHintListed, listed.hint)
        assertEquals("Share balances", listed.action)
    }

    @Test
    fun shadowCommitmentLines() {
        val copy = strk20Copy(shadow(), origin)!!
        assertEquals(
            listOf(
                "Share a private shadow account commitment for $origin",
                "Site-chosen scope label Market",
                "Nonce 0x7",
                "Shadow account anonymizer 0xabc",
            ),
            copy.lines,
        )
        assertEquals("Share commitment", copy.action)
        assertEquals("0x1", copy.address)
    }

    @Test
    fun siteLabelIsNotAPlaceholder() {
        val card = DappCard.Strk20ShadowCommitment("a", "0x1", NetworkId.MAINNET, "{origin}", null, "0xabc")
        assertEquals("Site-chosen scope label {origin}", strk20Copy(card, origin)!!.lines[1])
    }

    @Test
    fun invokeShowsExactActions() {
        val line = "Shadow account Market, nonce 0x1, collect all. Calls: 0x47.swap([])"
        val copy = strk20Copy(DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, listOf(line), false), origin)!!
        assertEquals(listOf(line, DappCopy.strk20ShadowControl), copy.lines)
        assertEquals(DappCopy.strk20Constraints, copy.constraints)
        val pool = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, listOf("Pool call"), false)
        assertEquals("no control line without a shadow invoke", listOf("Pool call"), strk20Copy(pool, origin)!!.lines)
    }

    @Test
    fun shadowOffMainnetNotSetUp() {
        assertEquals(Strk20Notice.SERVICES_UNAVAILABLE, strk20Notice(shadow(NetworkId.SEPOLIA), origin) { emptyMap() })
        val invoke = DappCard.Strk20Invoke("a", "0x1", NetworkId.SEPOLIA, listOf("Shadow account M, nonce 0x1"), false)
        assertEquals(Strk20Notice.SERVICES_UNAVAILABLE, strk20Notice(invoke, origin) { emptyMap() })
        val pool =
            DappCard.Strk20Invoke(
                "a",
                "0x1",
                NetworkId.SEPOLIA,
                listOf("Pool call to 0x1 with calldata []"),
                false,
            )
        assertNull(strk20Notice(pool, origin) { emptyMap() })
        assertNull(strk20Notice(shadow(), origin) { emptyMap() })
    }

    @Test
    fun fullTableRefusesNewScope() {
        val full = List(SHADOW_SCOPE_LIMIT) { scope("s$it") }
        assertEquals(Strk20Notice.RECORD_LIMIT, strk20Notice(shadow(), origin) { mapOf("acct" to full) })
        // Spread over accounts, it is still full.
        assertEquals(
            Strk20Notice.RECORD_LIMIT,
            strk20Notice(shadow(), origin) { mapOf("acct" to full.take(1), "other" to full.drop(1)) },
        )
        // A scope this account already recorded adds no record.
        assertNull(strk20Notice(shadow(), origin) { mapOf("acct" to full.drop(1) + scope("Market")) })
        assertNull(strk20Notice(shadow(), origin) { mapOf("acct" to full.drop(1)) })
        // Unreadable records leave the decision to the core.
        assertNull(strk20Notice(shadow(), origin) { null })
    }
}
