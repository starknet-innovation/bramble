package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.MultisigCall
import org.bramble.core.NetworkId
import org.bramble.core.Strk20CollectPolicy
import org.bramble.core.Strk20NoticeKind
import org.bramble.core.Strk20SettledToken
import org.bramble.core.Strk20ShadowInvokeReview
import org.bramble.core.Strk20ShadowSettlement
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
                "Shadow account anonymizer 0x0000000000000000000000000000000000000000000000000000000000000abc",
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
        assertEquals(
            listOf(
                line,
                "Runs 0 calls through your shadow account #1 for $origin",
                "Shadow account anonymizer 0x0000000000000000000000000000000000000000000000000000000000000abc",
                "Nothing settles back into private notes",
                DappCopy.strk20ShadowControl,
            ),
            copy.lines,
        )
        val bare = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, emptyList(), false, facts)
        assertEquals(listOf(DappCopy.strk20Outcome) + copy.lines.drop(1), strk20Copy(bare, origin)!!.lines)
        assertEquals(DappCopy.strk20Constraints, copy.constraints)
        val pool = DappCard.Strk20Invoke("a", "0x1", NetworkId.MAINNET, listOf("Pool call"), false, null)
        assertEquals("no control line without a shadow invoke", listOf("Pool call"), strk20Copy(pool, origin)!!.lines)
    }

    /**
     * The extension's `shadowInvokeSummaries` over wallet-core's own notice test batch: an own STRK
     * note, and ETH plus an untracked token to someone else under `collect_policy: all`.
     */
    @Test
    fun shadowInvokeSettlements() {
        // The core's `accountLabel` for these two felts (JVM tests have no native core).
        val short = { address: String -> "0x0000…" + address.removePrefix("0x").padStart(4, '0') }
        val call = MultisigCall(contractAddress = "0x123", entrypoint = "swap", calldata = emptyList())
        val settlements =
            listOf(
                Strk20ShadowSettlement("0x1", true, listOf(Strk20SettledToken("0x4718", "STRK"))),
                Strk20ShadowSettlement(
                    "0x999",
                    false,
                    listOf(Strk20SettledToken("0x49d3", "ETH"), Strk20SettledToken("0x777", null)),
                ),
            )
        val all = Strk20CollectPolicy.All
        val review = Strk20ShadowInvokeReview(origin, "Market", 16UL, "0xabc", settlements, all, listOf(call))
        assertEquals(
            listOf(
                "Runs 1 call through your shadow account #16 for $origin",
                "Shadow account anonymizer 0x0000000000000000000000000000000000000000000000000000000000000abc",
                "Settles STRK back into private notes",
                "Settles ETH, 0x0000…0777 into a private note for 0x0000…0999",
                "This shadow account's whole ETH, 0x0000…0777 balance goes to 0x0000…0999",
                DappCopy.strk20ShadowControl,
            ),
            strk20ShadowLines(review, short),
        )
        val diff = review.copy(collect = Strk20CollectPolicy.Diff, calls = listOf(call, call))
        val lines = strk20ShadowLines(diff, short)
        assertEquals("Runs 2 calls through your shadow account #16 for $origin", lines[0])
        assertEquals("no whole-balance line without all", 5, lines.size)
    }

    @Test
    fun noticeLinesAreTheExtensions() {
        assertEquals(DappCopy.strk20ServicesUnavailableNotice, strk20NoticeLine(Strk20NoticeKind.NO_ANONYMIZER))
        assertEquals(DappCopy.strk20RecordLimitNotice, strk20NoticeLine(Strk20NoticeKind.RECORD_LIMIT))
    }
}
