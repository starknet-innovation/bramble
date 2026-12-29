package org.bramble.wallet.ui.wallet

import androidx.compose.runtime.Composable
import org.bramble.wallet.WalletStore
import org.bramble.wallet.browser.ConnectedSitesScreen
import org.bramble.wallet.privacy.PrivacyUnlockScreen
import org.bramble.wallet.privacy.ShadowAccountsScreen

/** The flows that open a feature of their own: the browser, allowances, NFTs, staking. */
@Composable
internal fun ExploreFlowScreen(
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

        else -> {}
    }
}

/**
 * The Settings hub's own screens: accounts, network, appearance, security, reveal, remove, private
 * unlock, sites, shadow accounts.
 */
@Composable
internal fun SettingsFlowScreen(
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
        Flow.CONNECTED_SITES -> ConnectedSitesScreen(store, back = pop)
        Flow.SHADOW_ACCOUNTS -> ShadowAccountsScreen(store, back = pop)
        else -> Unit
    }
}

/** The flows that act on the active account's portfolio: privacy, deployment, tokens. */
@Composable
internal fun PortfolioFlowScreen(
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
