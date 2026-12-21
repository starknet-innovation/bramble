package org.bramble.wallet.browser

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import org.bramble.core.ConnectedSite
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.EmptyState
import org.bramble.wallet.design.ErrorPanel
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.shortAddress

/**
 * `connectedSitesFlow` (`support-flows.ts`), port of iOS `ConnectedSitesView`, from Settings ›
 * Connected sites: every site the person connected, whichever account is active, each with the
 * accounts it was given. Each account disconnects on its own; "Disconnect all" appears once a site
 * has more than one. A revoke goes through the store's one dapp session, which then tells the open
 * page.
 */
@Composable
fun ConnectedSitesScreen(
    store: WalletStore,
    back: () -> Unit,
) {
    val model =
        remember {
            val grants = store.dappRequests.sites
            ConnectedSitesModel(
                read = grants::list,
                revoke = { origin, accountId -> grants.revoke(origin, accountId, store.network.value) },
                notify = store::showNotice,
                fail = { store.showToast(it) },
            )
        }
    LaunchedEffect(model) { model.load() }
    val sites = model.sites
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(
            DappCopy.sitesTitle,
            subtitle = sites?.let { DappCopy.sitesCount.replace("{count}", it.size.toString()) },
            back = back,
        )
        Text(DappCopy.sitesHint, color = LocalSkin.current.muted, style = textStyle(BrambleTypeScale.body))
        when {
            model.loading -> {
                EmptyState(DappCopy.sitesLoading)
            }

            sites == null -> {
                ErrorPanel(DappCopy.sitesLoadFailed, retryLabel = DappCopy.sitesTryAgain, retry = model::load)
            }

            sites.isEmpty() -> {
                EmptyState(DappCopy.sitesEmpty)
            }

            else -> {
                val allRecords = store.collectAccounts().allRecords
                val multisigs by store.coordination.multisigs.collectAsState()
                sites.forEach { site ->
                    val entries = ConnectedSitesModel.entries(site, allRecords, multisigs)
                    SiteSection(site, entries) { model.disconnect(site.origin, it) }
                }
            }
        }
        Spacer(Modifier.height(BrambleSpace.lg))
    }
}

/**
 * `connectedSiteRow`: the origin and how many accounts it sees, each account with its own
 * Disconnect, and "Disconnect all" when there is a choice; [disconnect] takes an account id, or
 * null for the whole site.
 */
@Composable
private fun SiteSection(
    site: ConnectedSite,
    entries: List<ConnectedSitesModel.Entry>,
    disconnect: (String?) -> Unit,
) {
    val skin = LocalSkin.current
    val count = site.accounts.size
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xxs)) {
            Text(
                site.origin,
                color = skin.text,
                style = textStyle(BrambleTypeScale.mono, BrambleWeight.semibold, mono = true),
                modifier = Modifier.semantics { heading() },
            )
            Text(
                (if (count == 1) DappCopy.sitesSharedOne else DappCopy.sitesSharedMany).replace("{count}", "$count"),
                color = skin.muted,
                style = textStyle(BrambleTypeScale.caption),
            )
        }
        MenuGroup {
            entries.forEachIndexed { index, entry ->
                if (index > 0) MenuDivider()
                EntryRow(site.origin, entry) { disconnect(entry.id) }
            }
        }
        if (entries.size > 1) {
            val label = DappCopy.sitesDisconnectSite.replace("{origin}", site.origin)
            PillButton(
                DappCopy.sitesDisconnectAll,
                Modifier.semantics { contentDescription = label },
                kind = PillKind.DANGER,
            ) { disconnect(null) }
        }
    }
}

@Composable
private fun EntryRow(
    origin: String,
    entry: ConnectedSitesModel.Entry,
    disconnect: () -> Unit,
) {
    val skin = LocalSkin.current
    val label = DappCopy.sitesDisconnectAccount.replace("{name}", entry.name).replace("{origin}", origin)
    // As the allowance row: the pill fills the row's width, so it sits under the account.
    Column(
        Modifier.fillMaxWidth().padding(horizontal = BrambleSpace.lg, vertical = BrambleSpace.md),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.xxs),
    ) {
        Text(
            entry.name,
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(shortAddress(entry.address), color = skin.muted, style = textStyle(BrambleTypeScale.mono, mono = true))
        PillButton(
            DappCopy.sitesDisconnect,
            Modifier.padding(top = BrambleSpace.sm).semantics { contentDescription = label },
            kind = PillKind.DANGER,
            onClick = disconnect,
        )
    }
}
