package org.bramble.wallet.browser

import org.bramble.core.ConnectedAccount
import org.bramble.core.ConnectedSite
import org.bramble.core.CoreException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Settings › Connected sites as the screen drives it, as iOS `ConnectedSitesTests`: the list, a
 * disconnect of one account or the whole site with the extension's toasts, a refused revoke, a
 * failed read that is never shown as no sites, and the entry names. Here the core is a stub; the
 * real revoke, and the open page's `accountsChanged` after it, run in the instrumented
 * `ConnectedSitesTest`.
 */
class ConnectedSitesModelTest {
    private val alpha = "https://alpha.example"
    private val beta = "https://beta.example"
    private val first = ConnectedAccount("SN_MAIN:0x1", "0x1", false)
    private val second = ConnectedAccount("SN_MAIN:0x2", "0x2", false)

    private var stored = listOf(ConnectedSite(alpha, listOf(first, second)), ConnectedSite(beta, listOf(first)))
    private var readFails = false
    private var halfFails = false
    private val revoked = mutableListOf<Pair<String, String?>>()
    private val notices = mutableListOf<String>()
    private val failures = mutableListOf<String>()

    private fun model() =
        ConnectedSitesModel(
            read = {
                if (readFails) throw CoreException.InvalidInput("unreadable")
                stored
            },
            revoke = { origin, accountId ->
                if (!origin.startsWith("https://")) throw CoreException.InvalidInput("Invalid origin")
                revoked += origin to accountId
                stored =
                    stored.mapNotNull { site ->
                        val kept =
                            site.accounts.filter { site.origin != origin || (accountId != null && it.id != accountId) }
                        site.copy(accounts = kept).takeIf { kept.isNotEmpty() }
                    }
                if (halfFails) throw CoreException.InvalidInput("side file")
                stored
            },
            notify = { notices += it },
            fail = { failures += it },
        ).apply { load() }

    @Test
    fun listsEverySite() {
        val model = model()
        assertFalse(model.loading)
        assertEquals(listOf(alpha, beta), model.sites?.map { it.origin })
    }

    @Test
    fun disconnectOneKeepsTheSite() {
        val model = model()
        model.disconnect(alpha, first.id)
        assertEquals(listOf(alpha to first.id), revoked)
        assertEquals(listOf(second), model.sites?.first()?.accounts)
        assertEquals(listOf("Account disconnected"), notices)
    }

    @Test
    fun disconnectAllRemovesTheSite() {
        val model = model()
        model.disconnect(alpha, null)
        assertEquals(listOf(beta), model.sites?.map { it.origin })
        assertEquals(listOf("Site disconnected"), notices)
    }

    @Test
    fun refusedRevokeKeepsTheList() {
        val model = model()
        val before = model.sites
        model.disconnect("not an origin", null)
        assertEquals(before, model.sites)
        assertEquals(listOf("Revoke failed"), failures)
        assertTrue(notices.isEmpty())
    }

    @Test
    fun halfARevokeShowsWhatLanded() {
        val model = model()
        halfFails = true
        model.disconnect(alpha, first.id)
        assertEquals(listOf("Revoke failed"), failures)
        assertEquals("the vault half landed", listOf(second), model.sites?.first()?.accounts)
    }

    @Test
    fun failedReadIsNeverNoSites() {
        readFails = true
        val model = model()
        assertFalse(model.loading)
        assertNull("a failed read has no list", model.sites)
        readFails = false
        model.load()
        assertEquals(2, model.sites?.size)
    }

    @Test
    fun goneIdsKeepTheirAddress() {
        val site = ConnectedSite(alpha, listOf(first, ConnectedAccount("SN_MAIN:0x4", "0x4", true)))
        val entries = ConnectedSitesModel.entries(site, emptyList(), emptyList())
        assertEquals(listOf("Account no longer in this wallet", "Multisig account"), entries.map { it.name })
        assertEquals(listOf("0x1", "0x4"), entries.map { it.address })
    }
}
