package org.bramble.wallet.ui.wallet

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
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
import kotlinx.coroutines.launch
import org.bramble.core.explorerAccountUrl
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
import org.bramble.wallet.privacy.PrivacyUnlockScreen
import org.bramble.wallet.privacy.privacyStatusText
import org.bramble.wallet.refreshBalances
import org.bramble.wallet.send.LocalShowActivity
import org.bramble.wallet.send.SendScreen

/**
 * The wallet frame from `wallet-shell.ts` / `styles-dock.ts`, port of the iOS `WalletShell`:
 * persistent account header, the active dock screen with pull-to-refresh, and the floating dock.
 * Flow screens replace it (the system back gesture pops them); the accounts sheet opens over it.
 */
@Composable
fun WalletShell(store: WalletStore) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var flows by remember { mutableStateOf(listOf<Flow>()) }
    var accountsOpen by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    // The token a pushed Flow.TOKEN_DETAIL shows, and the token a pushed Flow.SEND opens on (null
    // for STRK): the flow stack holds screens, not arguments.
    var tokenId by remember { mutableStateOf("") }
    var sendToken by remember { mutableStateOf<String?>(null) }
    val pop = { flows = flows.dropLast(1) }
    val push = { next: Flow -> flows = flows + next }
    // A receipt's "View in Activity tab": every flow closes, whatever opened the journey.
    val showActivity = {
        store.tab = Tab.ACTIVITY
        flows = emptyList()
    }
    val openSend = { token: String? ->
        sendToken = token
        push(Flow.SEND)
    }
    val openSwap = { token: String? ->
        sendToken = token
        push(Flow.SWAP)
    }
    BackHandler(enabled = flows.isNotEmpty()) { pop() }
    CloseStaleSpend(store)

    val flow = flows.lastOrNull()
    if (flow != null) {
        Box(Modifier.fillMaxSize().background(skin.bg).safeDrawingPadding()) {
            CompositionLocalProvider(LocalShowActivity provides showActivity) {
                FlowScreen(flow, store, FlowArguments(tokenId, sendToken, openSend, openSwap, showActivity), pop, push)
            }
        }
        return
    }

    DockFrame(
        store = store,
        refreshing = refreshing,
        refresh = {
            scope.launch {
                refreshing = true
                store.refreshBalances()
                refreshing = false
            }
        },
    ) {
        WalletHeader(store, openAccounts = { accountsOpen = true }, openBrowser = { push(Flow.BROWSER) })
        DockScreen(store, push, openSend = { openSend(null) }, openSwap = { openSwap(null) }) { id ->
            tokenId = id
            push(Flow.TOKEN_DETAIL)
        }
    }
    if (accountsOpen) {
        AccountsSheet(
            store,
            onDismiss = { accountsOpen = false },
            openManage = { push(Flow.MANAGE_ACCOUNTS) },
            openMultisig = { push(Flow.READY_MULTISIG) },
        )
    }
}

/**
 * What a pushed flow needs beyond the store, since the flow stack holds screens only.
 *
 * @property tokenId the tracked token a [Flow.TOKEN_DETAIL] shows.
 * @property sendToken the token a [Flow.SEND] opens on (its address), or a [Flow.SWAP] sells (its
 *   tracked id); null opens Send on STRK and Swap on ETH → STRK.
 * @property openSend pushes [Flow.SEND] on a token (a token screen's Send).
 * @property openSwap pushes [Flow.SWAP] selling a token (a token screen's Swap).
 * @property showActivity closes every flow onto the Activity tab (a receipt's "View in Activity tab").
 */
private data class FlowArguments(
    val tokenId: String,
    val sendToken: String?,
    val openSend: (String?) -> Unit,
    val openSwap: (String?) -> Unit,
    val showActivity: () -> Unit,
)

/**
 * The pushed [flow]'s screen; [pop] returns to the one below it, [push] opens another, and
 * [arguments] carries what the flow shows.
 */
@Composable
private fun FlowScreen(
    flow: Flow,
    store: WalletStore,
    arguments: FlowArguments,
    pop: () -> Unit,
    push: (Flow) -> Unit,
) {
    when (flow) {
        Flow.RECEIVE -> {
            ReceiveScreen(store, back = pop, openPrivacy = { push(Flow.PRIVACY) })
        }

        Flow.SEND -> {
            SendScreen(
                store,
                back = pop,
                viewActivity = arguments.showActivity,
                openAddressBook = { push(Flow.ADDRESS_BOOK) },
                manageTokens = { push(Flow.TOKENS) },
                startToken = arguments.sendToken,
            )
        }

        Flow.SWAP -> {
            org.bramble.wallet.swap.SwapScreen(
                store,
                back = pop,
                viewActivity = arguments.showActivity,
                startToken = arguments.sendToken,
            )
        }

        Flow.ADDRESS_BOOK -> {
            org.bramble.wallet.coordination
                .AddressBookScreen(store, back = pop)
        }

        Flow.SHARED_ACCOUNTS -> {
            org.bramble.wallet.coordination
                .SharedAccountsScreen(store, back = pop)
        }

        Flow.READY_MULTISIG -> {
            org.bramble.wallet.coordination
                .ReadyMultisigScreen(store, back = pop)
        }

        Flow.BROWSER, Flow.ALLOWANCES, Flow.NFTS, Flow.STAKING -> {
            ExploreFlowScreen(flow, store, arguments, pop)
        }

        Flow.PRIVACY, Flow.DEPLOY, Flow.TOKEN_DETAIL, Flow.TOKENS, Flow.ADD_TOKEN, Flow.DISCOVER_TOKENS -> {
            PortfolioFlowScreen(flow, store, arguments, pop, push)
        }

        Flow.MANAGE_ACCOUNTS, Flow.NETWORK, Flow.APPEARANCE, Flow.SECURITY,
        Flow.REVEAL, Flow.REMOVE, Flow.PRIVACY_UNLOCK,
        -> {
            SettingsFlowScreen(flow, store, pop)
        }
    }
}

/** The flows that open a feature of their own: the browser, allowances, NFTs, staking. */
@Composable
private fun ExploreFlowScreen(
    flow: Flow,
    store: WalletStore,
    arguments: FlowArguments,
    pop: () -> Unit,
) {
    when (flow) {
        Flow.BROWSER -> {
            org.bramble.wallet.browser
                .BrowserScreen(store, back = pop)
        }

        Flow.ALLOWANCES -> {
            org.bramble.wallet.allowances
                .AllowancesScreen(store, viewActivity = arguments.showActivity, back = pop)
        }

        Flow.NFTS -> {
            org.bramble.wallet.nft
                .NftGalleryScreen(store, arguments.showActivity, pop)
        }

        Flow.STAKING -> {
            org.bramble.wallet.staking
                .StakingScreen(store, viewActivity = arguments.showActivity, back = pop)
        }

        else -> Unit
    }
}

/** The Settings hub's own screens: accounts, network, appearance, security, reveal, remove, private unlock. */
@Composable
private fun SettingsFlowScreen(
    flow: Flow,
    store: WalletStore,
    pop: () -> Unit,
) {
    when (flow) {
        Flow.MANAGE_ACCOUNTS -> ManageAccountsScreen(store, back = pop)
        Flow.NETWORK -> NetworkScreen(store, back = pop)
        Flow.APPEARANCE -> AppearanceScreen(store, back = pop)
        Flow.SECURITY -> SecurityScreen(store, back = pop)
        Flow.REVEAL -> RevealScreen(store, back = pop)
        Flow.REMOVE -> RemoveWalletScreen(store, back = pop)
        Flow.PRIVACY_UNLOCK -> PrivacyUnlockScreen(store, back = pop)
        else -> Unit
    }
}

/** The flows that act on the active account's portfolio: privacy, deployment, tokens. */
@Composable
private fun PortfolioFlowScreen(
    flow: Flow,
    store: WalletStore,
    arguments: FlowArguments,
    pop: () -> Unit,
    push: (Flow) -> Unit,
) {
    when (flow) {
        Flow.DEPLOY -> {
            org.bramble.wallet.send
                .DeployAccountScreen(store, viewActivity = arguments.showActivity, back = pop)
        }

        Flow.TOKEN_DETAIL -> {
            org.bramble.wallet.portfolio.TokenDetailScreen(
                store,
                arguments.tokenId,
                back = pop,
                send = arguments.openSend,
                swap = arguments.openSwap,
                journey = { push(Flow.PRIVACY) },
                stake = { push(Flow.STAKING) },
            )
        }

        Flow.TOKENS -> {
            org.bramble.wallet.portfolio.TokensScreen(
                store,
                back = pop,
                addToken = { push(Flow.ADD_TOKEN) },
                discoverTokens = { push(Flow.DISCOVER_TOKENS) },
            )
        }

        Flow.ADD_TOKEN -> {
            org.bramble.wallet.portfolio
                .AddTokenScreen(store, back = pop)
        }

        Flow.DISCOVER_TOKENS -> {
            org.bramble.wallet.portfolio
                .DiscoverTokensScreen(store, back = pop)
        }

        else -> {
            org.bramble.wallet.privacy
                .PrivacyJourneyScreen(
                    store,
                    chooseNetwork = { push(Flow.NETWORK) },
                    back = pop,
                    viewActivity = arguments.showActivity,
                )
        }
    }
}

/**
 * The dock screen for the selected tab; [openSend] opens the Send journey on STRK, [openSwap] the
 * Swap journey on ETH → STRK, [openToken] a tracked token's detail by id.
 */
@Composable
private fun DockScreen(
    store: WalletStore,
    push: (Flow) -> Unit,
    openSend: () -> Unit,
    openSwap: () -> Unit,
    openToken: (String) -> Unit,
) {
    when (store.tab) {
        Tab.HOME -> {
            HomeScreen(
                store,
                HomeActions(
                    receive = { push(Flow.RECEIVE) },
                    send = openSend,
                    swap = openSwap,
                    privacy = { push(Flow.PRIVACY) },
                    openToken = openToken,
                    manageTokens = { push(Flow.TOKENS) },
                    staking = { push(Flow.STAKING) },
                    nfts = { push(Flow.NFTS) },
                ),
            )
        }

        Tab.ACTIVITY -> {
            ActivityScreen(store)
        }

        Tab.SETTINGS -> {
            SettingsHubScreen(store, open = push)
        }
    }
}

/** The pull-to-refresh scroll column over which the floating dock sits; [content] fills the column. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DockFrame(
    store: WalletStore,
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
            tab = store.tab,
            onSelect = { store.tab = it },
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
    val account = store.activeRecord
    val explorer = account?.let { explorerAccountUrl(store.network, it.address) }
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
                    stateDescription = headerStatus(store, account?.displayName.orEmpty())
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
                    StatusDot(store.networkHealthy && store.portfolio.issue == null)
                    Text(store.networkLabel, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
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
private fun headerStatus(
    store: WalletStore,
    name: String,
): String {
    val network = store.portfolio.issue?.let { ", $it" } ?: if (store.networkHealthy) "" else ", network degraded"
    val privacy = store.privacyStatusText?.let { ", $it" }.orEmpty()
    return "$name, ${store.networkLabel}$network$privacy"
}
