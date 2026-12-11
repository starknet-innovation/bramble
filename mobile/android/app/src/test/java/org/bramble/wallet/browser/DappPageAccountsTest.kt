package org.bramble.wallet.browser

import org.bramble.core.NetworkId
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * `accountsChanged` as the sink decides it (wallet-core `docs/dapp-host.md`, the extension's
 * `pageEventsFor`): after each wallet change the host re-reads the page's accounts, and the page
 * hears only a list that differs from what it was last given. Here the core's re-read is a stub;
 * the real one runs in iOS `DappAccountsChangedTests` and the instrumented `DappAccountsChangedTest`.
 */
class DappPageAccountsTest {
    private val origin = "https://app.example.com"
    private val first = listOf("0x1")
    private val second = listOf("0x2")

    /** What the core's silent read answers next. */
    private var reads: List<String>? = first
    private val sent = mutableListOf<Pair<String, List<String>>>()

    private fun page(given: List<String>? = first) =
        DappPageAccounts { at, _ ->
            assertEquals(origin, at)
            reads
        }.apply {
            committed(this@DappPageAccountsTest.origin)
            gave(given)
            emit = { at, accounts -> sent += at to accounts }
        }

    private fun DappPageAccounts.after(now: List<String>?) {
        reads = now
        refresh(NetworkId.MAINNET)
    }

    private fun sentLists() = sent.map { it.second }

    @Test
    fun activeAccountChangeIsSent() {
        val page = page()
        // select_account, add/import/restore, network switch: the re-read finds another list.
        page.after(second)
        page.after(second)
        assertEquals(listOf(origin to second), sent)
    }

    @Test
    fun revokeOrHideSendsShorterList() {
        // revoke_origin of one account, set_account_hidden, remove_multisig.
        page(first + second).after(first)
        assertEquals(listOf(first), sentLists())
    }

    @Test
    fun lockSendsEmptyUnlockRestores() {
        val page = page()
        page.after(emptyList())
        page.after(first)
        assertEquals(listOf(emptyList(), first), sentLists())
    }

    @Test
    fun unchangedListSendsNothing() {
        page().after(first)
        assertEquals(emptyList<List<String>>(), sentLists())
    }

    @Test
    fun failedReadSendsNothing() {
        page().after(null)
        assertEquals(emptyList<List<String>>(), sentLists())
    }

    @Test
    fun neverGivenToldOnceItHasSome() {
        val page = page(given = null)
        page.after(emptyList())
        page.after(first)
        page.after(emptyList())
        assertEquals(listOf(first, emptyList()), sentLists())
    }

    @Test
    fun newPageStartsOver() {
        val page = page()
        page.committed(null)
        page.after(second)
        assertEquals("no page, no read", emptyList<List<String>>(), sentLists())
        page.committed(origin)
        page.after(emptyList())
        assertEquals("a new page was never given accounts", emptyList<List<String>>(), sentLists())
        page.after(first)
        assertEquals(listOf(first), sentLists())
    }

    @Test
    fun sameOriginCommitStartsOver() {
        val page = page()
        page.committed(origin)
        page.after(emptyList())
        assertEquals("the new document was never given accounts", emptyList<List<String>>(), sentLists())
    }

    @Test
    fun inPageRouteChangeKeepsWhatWasGiven() {
        // A single-page app's pushState or hash change reaches the host as a commit of the same
        // document: the page keeps its accounts, so a later lock still tells it.
        val page = page()
        page.committed(origin, newDocument = false)
        page.committed(origin, newDocument = false)
        page.after(emptyList())
        assertEquals(listOf(emptyList<String>()), sentLists())
    }
}
