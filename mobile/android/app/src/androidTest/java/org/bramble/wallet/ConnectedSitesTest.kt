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
 * Connected sites through a real core, as iOS `ConnectedSitesTests`: the sink's grants list the
 * site a card connected, a revoke removes it, and the open page hears `accountsChanged`.
 */
@RunWith(AndroidJUnit4::class)
class ConnectedSitesTest {
    private val origin = "https://app.example.com"
    private val id = "0f8fad5b-d9cb-469f-a165-70867728950e"

    @Test
    fun revokeTellsTheOpenPage() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(context.cacheDir, UUID.randomUUID().toString())
        val core = WalletCore(dir.absolutePath, DeviceClock(context.contentResolver))
        core.createWallet("a strong password", 12u)
        val account = core.activeAccount() ?: core.addRegularAccount(NetworkId.MAINNET)
        val sink = DappRequestSink(core, http = PortfolioTransport { HttpOutcome(0u, null, null, false) })
        val sent = mutableListOf<List<String>>()
        sink.page.committed(origin)
        sink.page.emit = { _, accounts -> sent += accounts }
        sink.answer(DappRequest(origin, id, "wallet_requestAccounts"), NetworkId.MAINNET)
        sink.approve(sink.cards.single(), account.id)

        val site = sink.sites.list().single()
        assertEquals(origin, site.origin)
        assertEquals(listOf(account.id), site.accounts.map { it.id })

        assertEquals(emptyList<Any>(), sink.sites.revoke(origin, account.id, NetworkId.MAINNET))
        assertEquals(listOf(emptyList<String>()), sent)
    }
}
