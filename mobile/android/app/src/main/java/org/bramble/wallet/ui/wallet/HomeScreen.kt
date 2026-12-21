package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch
import org.bramble.wallet.FeatureFlagStore
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSize
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.IconButton
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.fillPress
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.nft.nftsVisible
import org.bramble.wallet.readOnly
import org.bramble.wallet.refreshBalances
import org.bramble.wallet.shieldReadOnly
import org.bramble.wallet.staking.StakingCopy
import org.bramble.wallet.stakingAvailable
import org.bramble.wallet.strkFunded
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.collectEnabled

/**
 * `homeView()` from `portfolio/home-view.ts`, port of the iOS `HomeView`: hero total, the four
 * major actions (Send opens `SendScreen` for an OpenZeppelin account only), and the token list,
 * all from the portfolio store (prices, tracked tokens, the one balance read), the read-only flag
 * and its recovery action ([RecoveryNoticeCard], `readOnlyNotice`), and the pre-fix Ready key
 * notice. A read-only account greys Send and Swap, and Shield unless it is an undeployed Braavos
 * account. Home flags an undeployed account only when it is a Braavos one ("Not deployed"); any
 * other's first send deploys it, and Settings' "This account" offers the Deploy account screen.
 * The Shield gate takes the core's judgement of the account's deployment.
 */
@Composable
fun HomeScreen(
    store: WalletStore,
    actions: HomeActions,
) {
    val skin = LocalSkin.current
    var menuOpen by remember { mutableStateOf(false) }
    val accounts by store.accounts.collectAsState()
    val network by store.network.collectAsState()
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xl)) {
        Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
            org.bramble.wallet.portfolio
                .PortfolioHeroSection(store.portfolio)
            org.bramble.wallet.privacy
                .ShieldedHeroLabel(store)
            RecoveryNoticeCard(store)
            ReadyKeyNoticeCard(store, moveFunds = actions.send)
        }
        ActionRow(store, actions)
        Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Tokens",
                    color = skin.text,
                    style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    BrambleIconName.MORE_HORIZONTAL,
                    "Portfolio actions",
                    tint = skin.muted,
                ) { menuOpen = !menuOpen }
            }
            if (menuOpen) {
                PortfolioMenu(store, actions) { menuOpen = false }
            }
            org.bramble.wallet.portfolio
                .PortfolioTokenList(
                    store.portfolio,
                    open = actions.openToken,
                    manage = actions.manageTokens,
                    // On the app scope, as iOS's Task: leaving Home does not cut a retry short.
                    retry = { store.appScope.launch { store.refreshBalances() }.join() },
                ) {
                    org.bramble.wallet.privacy
                        .PrivacyRetryRow(store)
                }
        }
        if (store.nftsVisible) {
            MenuGroup { MenuRow(BrambleIconName.IMAGE, "NFTs", onClick = actions.nfts) }
        }
        // Where the core's staking policy is on (Mainnet): the extension's Staking tab.
        if (stakingAvailable(accounts.active, network)) {
            MenuGroup {
                MenuRow(BrambleIconName.TRENDING_UP, StakingCopy.title, onClick = actions.staking)
            }
        }
    }
}

/**
 * `.action-row`: Send, Swap, Receive and Shield, four across or two by two ([HomeActionLayout]);
 * Send and Swap need an unlocked account that is not read-only; Shield is greyed for a read-only
 * one too, unless it is an undeployed Braavos account.
 */
@Composable
private fun ActionRow(
    store: WalletStore,
    actions: HomeActions,
) {
    val active = store.collectAccounts().active
    val network by store.network.collectAsState()
    val signability by store.signability.collectAsState()
    val deployment by store.deployment.collectAsState()
    HomeActionLayout {
        ActionTile("Send", BrambleIconName.SEND, enabled = active != null && !readOnly(signability)) {
            actions.send()
        }
        // Hidden while the remote `swap.enabled` kill switch is on for this network.
        if (store.flags.collectEnabled(FeatureFlagStore.SWAP, network)) {
            ActionTile(
                org.bramble.wallet.swap.SwapCopy.homeAction,
                BrambleIconName.SWAP,
                enabled = active != null && !readOnly(signability),
                onClick = actions.swap,
            )
        }
        ActionTile("Receive", BrambleIconName.QR_CODE, onClick = actions.receive)
        org.bramble.wallet.privacy.ShieldActionTile(
            org.bramble.core.shieldTile(
                network,
                deployment,
                store.strkFunded(
                    store.portfolio.balances
                        .collectAsState()
                        .value,
                ),
                store.privacy.reading
                    .collectAsState()
                    .value,
            ),
            readOnly = shieldReadOnly(signability),
            journey = actions.privacy,
        )
    }
}

/**
 * Where Home's controls lead, wired by the shell: the flows it pushes and a token's detail by id.
 *
 * @property receive opens Receive.
 * @property send opens the Send journey (OpenZeppelin accounts only).
 * @property swap opens the Swap journey.
 * @property privacy opens the privacy journey (every enabled Shield tile).
 * @property openToken opens a tracked token's detail by its token id.
 * @property manageTokens opens the token list (Manage tokens).
 * @property staking opens staking, offered only where the core's policy has it on.
 * @property nfts opens the NFT gallery when preview and display are enabled.
 * @property settings switches the dock to the Settings tab.
 */
data class HomeActions(
    val receive: () -> Unit,
    val send: () -> Unit,
    val swap: () -> Unit,
    val privacy: () -> Unit,
    val openToken: (String) -> Unit,
    val manageTokens: () -> Unit,
    val staking: () -> Unit = {},
    val nfts: () -> Unit = {},
    val settings: () -> Unit = {},
)

/** A disabled action tile's opacity. */
private const val DISABLED_TILE_ALPHA = 0.4f

/** `.action-tile`: accent-soft ground, 22.5dp icon over a caption label. */
@Composable
internal fun ActionTile(
    title: String,
    icon: BrambleIconName,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val skin = LocalSkin.current
    Column(
        modifier
            .alpha(if (enabled) 1f else DISABLED_TILE_ALPHA)
            .fillPress(
                skin.accentSoft,
                skin.accentSoft.copy(alpha = 0.8f),
                RoundedCornerShape(BrambleRadius.lg),
                pressedScale = 0.97f,
                enabled = enabled,
                onClick = onClick,
            ).heightIn(min = BrambleSize.actionTile),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs, Alignment.CenterVertically),
    ) {
        BrambleIcon(icon, skin.accent, BrambleControl.majorIcon)
        Text(
            title,
            color = skin.accent,
            textAlign = TextAlign.Center,
            style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
        )
    }
}

/**
 * The Tokens heading's overflow (iOS `PortfolioHome.header` menu): manage, settings, refresh. It
 * opens in place under the heading rather than in a popup window, which `FLAG_SECURE` may not
 * cover (`SourceHygieneTest`); [close] folds it after any action, as iOS's menu does.
 */
@Composable
private fun PortfolioMenu(
    store: WalletStore,
    actions: HomeActions,
    close: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    MenuGroup {
        MenuRow(BrambleIconName.COINS, "Manage tokens") {
            close()
            actions.manageTokens()
        }
        MenuDivider()
        MenuRow(BrambleIconName.SETTINGS, "Wallet settings") {
            close()
            actions.settings()
        }
        MenuDivider()
        MenuRow(BrambleIconName.REFRESH, "Refresh portfolio", chevron = false) {
            close()
            scope.launch { store.portfolio.refresh(force = true) }
        }
    }
}
