package org.bramble.wallet

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.bramble.core.HttpOutcome
import org.bramble.core.NetworkId
import org.bramble.core.WalletCore
import org.bramble.wallet.browser.DappRequest
import org.bramble.wallet.browser.DappRequestSink
import org.bramble.wallet.portfolio.PortfolioTransport
import org.bramble.wallet.security.DeviceClock
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/**
 * `accountsChanged` through a real core, as iOS `DappAccountsChangedTests`: after a wallet change
 * the sink re-reads the open page's accounts and sends only a list that differs from the one the
 * page was last given. The store's calls into it are one line each (`refreshPageAccounts`).
 */
@RunWith(AndroidJUnit4::class)
class DappAccountsChangedTest {
    private val origin = "https://app.example.com"
    private val id = "0f8fad5b-d9cb-469f-a165-70867728950e"
    private val password = "a strong password"
    private val sent = mutableListOf<List<String>>()

    private fun connected(): Triple<WalletCore, DappRequestSink, String> {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, UUID.randomUUID().toString())
        val core = WalletCore(dir.absolutePath, DeviceClock(context.contentResolver))
        core.createWallet(password, 12u)
        val account = core.activeAccount() ?: core.addRegularAccount(NetworkId.MAINNET)
        val sink = DappRequestSink(core, http = PortfolioTransport { HttpOutcome(0u, null, null, false) })
        sink.page.committed(origin)
        sink.page.emit = { at, accounts ->
            assertEquals(origin, at)
            sent += accounts
        }
        sink.answer(DappRequest(origin, id, "wallet_requestAccounts"), NetworkId.MAINNET)
        assertEquals(1, sink.approve(sink.cards.single(), account.id).size)
        return Triple(core, sink, account.address)
    }

    @Test
    fun activeAccountChangeIsSent() {
        val (core, sink, address) = connected()
        sink.page.refresh(NetworkId.MAINNET)
        assertEquals("nothing changed", emptyList<List<String>>(), sent)
        val first = checkNotNull(core.activeAccount()).id
        core.addRegularAccount(NetworkId.MAINNET)
        sink.page.refresh(NetworkId.MAINNET)
        assertEquals(listOf(emptyList<String>()), sent)
        core.selectAccount(first)
        sink.page.refresh(NetworkId.MAINNET)
        assertEquals(listOf(emptyList(), listOf(address)), sent)
    }

    @Test
    fun lockSendsEmptyUnlockRestores() {
        val (core, sink, address) = connected()
        core.lock()
        sink.page.refresh(NetworkId.MAINNET)
        core.unlock(password)
        sink.page.refresh(NetworkId.MAINNET)
        assertEquals(listOf(emptyList(), listOf(address)), sent)
    }

    @Test
    fun neverGivenToldOnceItHasSome() {
        val (core, sink, address) = connected()
        sink.pageGone()
        sink.page.committed(origin)
        core.lock()
        sink.page.refresh(NetworkId.MAINNET)
        assertEquals(emptyList<List<String>>(), sent)
        core.unlock(password)
        sink.page.refresh(NetworkId.MAINNET)
        assertEquals(listOf(listOf(address)), sent)
    }
}
