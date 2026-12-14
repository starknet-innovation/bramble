package org.bramble.wallet.privacy

import org.bramble.core.Strk20InvokeFee
import org.bramble.core.Strk20ShadowAccountBalance
import org.bramble.core.Strk20ShadowAccountEntry
import org.bramble.core.Strk20ShadowBalances
import org.bramble.core.Strk20ShadowSweepReview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

/**
 * Check balances and Sweep, twin of the iOS `ShadowSweepTests`: the list's lines and the sweep's
 * review sentences against the extension's recorded answers (`extension-strk20-shadow-ops.jsonl`).
 * The real-core read and sweep are covered on iOS (a JVM test has no core).
 */
class ShadowSweepTest {
    private fun case(id: String): String =
        File(
            "../../core/tests/fixtures/extension-strk20-shadow-ops.jsonl",
        ).readLines().first { it.contains(""""id":"$id"""") }

    @Test
    fun listReadsAsTheExtensionShowsIt() {
        val empty = Strk20ShadowAccountEntry("0x1", "0x5ad00001", true, true, emptyList())
        assertEquals("#1", ShadowBalances.label(empty.nonce))
        assertEquals("No tracked tokens", ShadowBalances.holdings(empty))
        val held =
            Strk20ShadowAccountEntry(
                "0xa",
                "0x5ad0000a",
                false,
                false,
                listOf(
                    Strk20ShadowAccountBalance("s", "STRK", "0x1", "1.5"),
                    Strk20ShadowAccountBalance("e", "ETH", "0x1", "0.1"),
                ),
            )
        assertEquals("#10", ShadowBalances.label(held.nonce))
        assertEquals("1.5 STRK, 0.1 ETH", ShadowBalances.holdings(held))
        assertEquals(
            "Not listable through the anonymizer: #18446744073709551615, #18446744073709551616",
            ShadowBalances.unlisted(
                Strk20ShadowBalances(emptyList(), listOf("0xffffffffffffffff", "0x10000000000000000")),
            ),
        )
        assertNull(ShadowBalances.unlisted(Strk20ShadowBalances(emptyList(), emptyList())))
    }

    @Test
    fun reviewIsTheExtensionsSentences() {
        listOf(
            "one-token" to ("1" to listOf("STRK")),
            "several-tokens-scan-window-nonce" to ("3" to listOf("STRK", "ETH")),
        ).forEach { (id, facts) ->
            val review =
                Strk20ShadowSweepReview(
                    "a",
                    "https://example.com",
                    "Market",
                    facts.first,
                    "0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7",
                    facts.second,
                    Strk20InvokeFee("0x1", "0x49d", "1", 0uL),
                )
            val recorded = case(id).substringAfter("\"summaries\":[").substringBefore("]")
            assertEquals(
                id,
                recorded,
                sweepLines(review, "0.000000000000000001 ETH").joinToString(",") { "\"$it\"" },
            )
        }
    }
}
