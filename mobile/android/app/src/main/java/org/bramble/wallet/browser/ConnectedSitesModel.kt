package org.bramble.wallet.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.bramble.core.AccountRecord
import org.bramble.core.ConnectedSite
import org.bramble.core.CoreException
import org.bramble.core.DappSession
import org.bramble.core.MultisigRecord
import org.bramble.core.NetworkId

/**
 * Settings › Connected sites over [DappRequestSink]'s session (wallet-core A9), as iOS
 * `DappRequestSink.connectedSites` and `revoke`: a revoke then re-reads the open page's accounts
 * through [page], which sends `accountsChanged` if it lost any.
 */
internal class DappSiteGrants(
    private val session: DappSession,
    private val page: DappPageAccounts,
) {
    /** Every site the person connected. Throws the core's error. */
    fun list(): List<ConnectedSite> = session.connectedSites()

    /** Disconnects [accountId] from [origin], or the whole site when null; returns the list after it. */
    fun revoke(
        origin: String,
        accountId: String?,
        shown: NetworkId,
    ): List<ConnectedSite> =
        // The vault half commits before the multisig side file, so the page is re-read even when
        // the revoke throws.
        try {
            session.revokeOrigin(origin, accountId)
        } finally {
            page.refresh(shown)
        }
}

/**
 * The connected-sites screen's state, as iOS `ConnectedSitesModel` (`ConnectedSitesState` in
 * `support-flows.ts`): the [sites], or null while [loading] or after a failed read. A failed read
 * is never shown as no sites: that claim needs an answer, and it would hide the disconnect
 * controls. A disconnect toasts as the extension does: [notify] on success, [fail] on a refusal.
 */
internal class ConnectedSitesModel(
    private val read: () -> List<ConnectedSite>,
    private val revoke: (origin: String, accountId: String?) -> List<ConnectedSite>,
    private val notify: (String) -> Unit,
    private val fail: (String) -> Unit,
) {
    /** The sites as last read or revoked; null until a read answers, and after one fails. */
    var sites by mutableStateOf<List<ConnectedSite>?>(null)
        private set

    /** True until the first read answers or fails. */
    var loading by mutableStateOf(true)
        private set

    /** Reads the list again; a failure leaves no list. */
    fun load() {
        sites =
            try {
                read()
            } catch (ignored: CoreException) {
                null
            }
        loading = false
    }

    /** Disconnects [accountId] from [origin], or the whole site when null (`bindConnectedSites`). */
    fun disconnect(
        origin: String,
        accountId: String?,
    ) {
        try {
            sites = revoke(origin, accountId)
            notify(if (accountId == null) DappCopy.sitesSiteDisconnected else DappCopy.sitesAccountDisconnected)
        } catch (ignored: CoreException) {
            fail(DappCopy.sitesRevokeFailed)
            // Half a revoke may have landed: show what the core holds now.
            load()
        }
    }

    /** One account a site was given, named as the wallet shows it elsewhere, with its full address. */
    data class Entry(
        val id: String,
        val name: String,
        val address: String,
    )

    /** `siteEntries` and the hub's names. */
    companion object {
        /**
         * Each id of [site] named from [records] and [multisigs]; an id the wallet no longer holds
         * still shows the address it carries.
         */
        fun entries(
            site: ConnectedSite,
            records: List<AccountRecord>,
            multisigs: List<MultisigRecord>,
        ): List<Entry> =
            site.accounts.map { account ->
                if (account.multisig) {
                    val record = multisigs.firstOrNull { it.id == account.id }
                    Entry(account.id, record?.name ?: DappCopy.sitesMultisigAccount, record?.address ?: account.address)
                } else {
                    val record = records.firstOrNull { it.id == account.id }
                    Entry(
                        account.id,
                        record?.displayName ?: DappCopy.sitesAccountGone,
                        record?.address ?: account.address,
                    )
                }
            }
    }
}
