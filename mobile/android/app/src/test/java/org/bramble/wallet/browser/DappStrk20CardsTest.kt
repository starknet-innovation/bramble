package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.NetworkId
import org.bramble.core.Strk20CollectPolicy
import org.bramble.core.Strk20NoticeKind
import org.bramble.core.Strk20ShadowInvokeReview
import org.junit.Assert.assertEquals
import org.junit.Test

/** The STRK20 site cards' copy and the core's close-only notices, in the extension's words. */
class DappStrk20CardsTest {
    private val origin = "https://app.example.com"

    private fun shadow(network: NetworkId = NetworkId.MAINNET) =
        DappCard.Strk20ShadowCommitment("acct", "0x1", network, "Market", "0x7", "0xabc")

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
        val facts =
            Strk20ShadowInvokeReview(
                origin,
                "Market",
                1UL,
                "0xabc",
                emptyList(),
                Strk20CollectPolicy.All,
                emptyList(),
            )
        val card = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, listOf(line), false, facts)
        val copy = strk20Copy(card, origin)!!
        assertEquals(listOf(line, DappCopy.strk20ShadowControl), copy.lines)
        val bare = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, emptyList(), false, facts)
        assertEquals(listOf(DappCopy.strk20Outcome, DappCopy.strk20ShadowControl), strk20Copy(bare, origin)!!.lines)
        assertEquals(DappCopy.strk20Constraints, copy.constraints)
        val pool = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, listOf("Pool call"), false, null)
        assertEquals("no control line without a shadow invoke", listOf("Pool call"), strk20Copy(pool, origin)!!.lines)
    }

    @Test
    fun noticeLinesAreTheExtensions() {
        assertEquals(DappCopy.strk20ServicesUnavailableNotice, strk20NoticeLine(Strk20NoticeKind.NO_ANONYMIZER))
        assertEquals(DappCopy.strk20RecordLimitNotice, strk20NoticeLine(Strk20NoticeKind.RECORD_LIMIT))
    }
}
