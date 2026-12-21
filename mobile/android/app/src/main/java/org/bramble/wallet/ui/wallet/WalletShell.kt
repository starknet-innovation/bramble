package org.bramble.wallet.ui.wallet

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import kotlinx.coroutines.launch
import org.bramble.core.explorerAccountUrl
import org.bramble.wallet.AppViewModel
import org.bramble.wallet.NetworkPreference
import org.bramble.wallet.Tab
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.AccountAvatar
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.IconButton
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.StatusDot
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.portfolio.portfolioIssue
import org.bramble.wallet.privacy.privacyStatusText
import org.bramble.wallet.refreshBalances
import org.bramble.wallet.send.LocalShowActivity
import org.bramble.wallet.ui.collectAccounts

/**
 * The wallet frame from `wallet-shell.ts` / `styles-dock.ts`, port of the iOS `WalletShell`:
 * persistent account header, the active dock screen with pull-to-refresh, and the floating dock.
 * Flow screens replace it as Navigation 3 entries over [AppViewModel.stack] (the system back
 * gesture pops them); the accounts sheet opens over it. Each entry gets its own ViewModelStore from
 * [AppViewModel.entryStores], cleared on pop and on lock.
 */
@Composable
fun WalletShell(
    store: WalletStore,
    app: AppViewModel,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var accountsOpen by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    NavDisplay(
        backStack = app.stack,
        onBack = app::pop,
        entryDecorators =
            listOf(
                rememberSaveableStateHolderNavEntryDecorator(),
                rememberViewModelStoreNavEntryDecorator(app.entryStores),
            ),
        // Screens switch with a cut, as before Navigation 3.
        transitionSpec = { cut() },
        popTransitionSpec = { cut() },
        predictivePopTransitionSpec = { cut() },
    ) { key ->
        NavEntry(key) {
            if (key == WalletKey.Dock) {
                DockFrame(
                    app = app,
                    refreshing = refreshing,
                    refresh = {
                        scope.launch {
                            refreshing = true
                            store.refreshBalances()
                            refreshing = false
                        }
                    },
                ) {
                    WalletHeader(
                        store,
                        openAccounts = { accountsOpen = true },
                        openBrowser = { app.push(WalletKey.Browser) },
                    )
                    DockScreen(store, app)
                }
                if (accountsOpen) {
                    AccountsSheet(
                        store,
                        onDismiss = { accountsOpen = false },
                        openManage = { app.push(WalletKey.ManageAccounts) },
                        openMultisig = { app.push(WalletKey.ReadyMultisig) },
                    )
                }
            } else {
                Box(Modifier.fillMaxSize().background(skin.bg).safeDrawingPadding()) {
                    CompositionLocalProvider(LocalShowActivity provides app::showActivity) {
                        FlowScreen(key, store, app)
                    }
                }
            }
        }
    }
}

/** No animation: one screen replaces the other in a single frame. */
private fun cut(): ContentTransform = EnterTransition.None togetherWith ExitTransition.None

/** The dock screen for [AppViewModel.tab]; Send opens on STRK and Swap on ETH → STRK. */
@Composable
private fun DockScreen(
    store: WalletStore,
    app: AppViewModel,
) {
    when (app.tab) {
        Tab.HOME -> {
            HomeScreen(
                store,
                HomeActions(
                    receive = { app.push(WalletKey.Receive) },
                    send = { app.push(WalletKey.Send(null)) },
                    swap = { app.push(WalletKey.Swap(null)) },
                    privacy = { app.push(WalletKey.Privacy()) },
                    openToken = { app.push(WalletKey.TokenDetail(it)) },
                    manageTokens = { app.push(WalletKey.Tokens) },
                    staking = { app.push(WalletKey.Staking) },
                    nfts = { app.push(WalletKey.Nfts) },
                    settings = { app.tab = Tab.SETTINGS },
                ),
            )
        }

        Tab.ACTIVITY -> {
            ActivityScreen(store)
        }

        Tab.SETTINGS -> {
            SettingsHubScreen(store, open = app::push)
        }
    }
}

/** The pull-to-refresh scroll column over which the floating dock sits; [content] fills the column. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DockFrame(
    app: AppViewModel,
    refreshing: Boolean,
    refresh: () -> Unit,
    content: @Composable () -> Unit,
) {
    val skin = LocalSkin.current
    val refreshState = rememberPullToRefreshState()
    Box(Modifier.fillMaxSize().background(skin.bg)) {
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = refresh,
            state = refreshState,
            modifier = Modifier.fillMaxSize().safeDrawingPadding(),
            indicator = {
                PullToRefreshDefaults.Indicator(
                    state = refreshState,
                    isRefreshing = refreshing,
                    containerColor = skin.panel,
                    color = skin.text,
                    modifier = Modifier.align(Alignment.TopCenter),
                )
            },
        ) {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
                verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
            ) {
                content()
                // Clearance for the floating dock: item, its padding, and the gap above the inset.
                Spacer(Modifier.height(BrambleControl.dockItem + BrambleSpace.md + BrambleSpace.lg + BrambleSpace.lg))
            }
        }
        FloatingDock(
            tab = app.tab,
            onSelect = { app.tab = it },
            modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = BrambleSpace.lg),
        )
    }
}

/**
 * `.wallet-header` (`docs/accounts.md` §2.1): avatar, the core's display name with the drawer
 * chevron, network status, actions. No address and no copy here, as in the extension.
 */
@Composable
private fun WalletHeader(
    store: WalletStore,
    openAccounts: () -> Unit,
    openBrowser: () -> Unit,
) {
    val skin = LocalSkin.current
    val account = store.collectAccounts().active
    val network by store.network.collectAsState()
    val label = NetworkPreference.label(network)
    val explorer = account?.let { explorerAccountUrl(network, it.address) }
    val portfolio = store.portfolio
    val balanceError by portfolio.balanceError.collectAsState()
    val issue =
        portfolioIssue(
            balanceError,
            portfolio.balances.collectAsState().value,
            portfolio.priceView.collectAsState().value,
        )
    val spoken = headerStatus(store, account?.displayName.orEmpty(), label, issue, balanceError == null)
    Row(
        Modifier.fillMaxWidth().padding(top = BrambleSpace.sm),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier
                .weight(1f)
                .semantics(mergeDescendants = true) {
                    contentDescription = "Accounts"
                    role = Role.Button
                    // `aria-describedby="network-status-detail"`: the header's data-freshness copy.
                    stateDescription = spoken
                }.clickable(onClick = openAccounts),
            horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AccountAvatar(account?.address ?: "0x0")
            Column(verticalArrangement = Arrangement.spacedBy(BrambleLayout.subtitleGap)) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        account?.displayName.orEmpty(),
                        color = skin.text,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = textStyle(BrambleTypeScale.body, BrambleWeight.bold),
                    )
                    BrambleIcon(BrambleIconName.CHEVRON_DOWN, skin.muted, BrambleLayout.accountChevron)
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(BrambleLayout.pillGap),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    StatusDot(balanceError == null && issue == null)
                    Text(label, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
                }
            }
        }
        HeaderActions(store, explorer, openBrowser)
    }
}

/**
 * The header's browser control, explorer link ([explorer] is null where the network has none) and
 * lock control.
 */
@Composable
private fun HeaderActions(
    store: WalletStore,
    explorer: String?,
    openBrowser: () -> Unit,
) {
    val skin = LocalSkin.current
    val context = LocalContext.current
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
        IconButton(BrambleIconName.GLOBE, "Browser", tint = skin.muted, onClick = openBrowser)
        IconButton(
            BrambleIconName.EXTERNAL_LINK,
            if (explorer != null) "Open in explorer" else "Explorer unavailable on this network",
            tint = skin.muted,
            enabled = explorer != null,
        ) {
            if (explorer != null) {
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(explorer)))
                } catch (ignored: ActivityNotFoundException) {
                    store.showToast("No app can open the explorer link")
                }
            }
        }
        IconButton(BrambleIconName.LOCK, "Lock wallet", tint = skin.muted) { store.lock() }
    }
}

/**
 * The account trigger's spoken value (iOS `WalletShell` header): the name, the network, then the
 * portfolio's data issue (else a degraded-network note) and the private-balance status.
 */
@Composable
private fun headerStatus(
    store: WalletStore,
    name: String,
    label: String,
    issue: String?,
    healthy: Boolean,
): String {
    val network = issue?.let { ", $it" } ?: if (healthy) "" else ", network degraded"
    val status =
        privacyStatusText(
            store.network.collectAsState().value,
            store.privacy.reading
                .collectAsState()
                .value,
        )
    val privacy = status?.let { ", $it" }.orEmpty()
    return "$name, $label$network$privacy"
}
