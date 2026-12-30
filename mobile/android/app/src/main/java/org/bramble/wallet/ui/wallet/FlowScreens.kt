package org.bramble.wallet.ui.wallet

import androidx.compose.runtime.Composable
import org.bramble.wallet.AppViewModel
import org.bramble.wallet.WalletStore
import org.bramble.wallet.browser.ConnectedSitesScreen
import org.bramble.wallet.privacy.PrivacyUnlockScreen
import org.bramble.wallet.privacy.ShadowAccountsScreen

/**
 * The pushed [key]'s screen; its back pops [AppViewModel.stack], and a receipt's "View in Activity
 * tab" closes every flow ([AppViewModel.showActivity]).
 */
@Composable
internal fun FlowScreen(
    key: WalletKey,
    store: WalletStore,
    app: AppViewModel,
) {
    val pop = app::pop
    when (key) {
        WalletKey.Receive -> {
            ReceiveScreen(store, back = pop, openPrivacy = { app.push(WalletKey.Privacy()) })
        }

        is WalletKey.Send -> {
            org.bramble.wallet.send.SendScreen(
                store,
                back = pop,
                viewActivity = app::showActivity,
                openAddressBook = { app.push(WalletKey.AddressBook) },
                manageTokens = { app.push(WalletKey.Tokens) },
                startToken = key.token,
            )
        }

        is WalletKey.Swap -> {
            org.bramble.wallet.swap.SwapScreen(
                store,
                back = pop,
                viewActivity = app::showActivity,
                startToken = key.token,
            )
        }

        WalletKey.AddressBook -> {
            org.bramble.wallet.coordination
                .AddressBookScreen(store, back = pop)
        }

        WalletKey.SharedAccounts -> {
            org.bramble.wallet.coordination
                .SharedAccountsScreen(store, back = pop)
        }

        WalletKey.ReadyMultisig -> {
            org.bramble.wallet.coordination
                .ReadyMultisigScreen(store, back = pop)
        }

        WalletKey.Browser, WalletKey.Allowances, WalletKey.Nfts, WalletKey.Staking -> {
            ExploreFlowScreen(key, store, app)
        }

        is WalletKey.Privacy, WalletKey.Deploy, is WalletKey.TokenDetail, WalletKey.Tokens, WalletKey.AddToken,
        WalletKey.DiscoverTokens,
        -> {
            PortfolioFlowScreen(key, store, app)
        }

        WalletKey.ManageAccounts, WalletKey.Network, WalletKey.Appearance, WalletKey.Security,
        WalletKey.Reveal, WalletKey.Remove, WalletKey.PrivacyUnlock, WalletKey.ConnectedSites,
        WalletKey.ShadowAccounts,
        -> {
            SettingsFlowScreen(key, store, pop)
        }

        // The root renders the dock frame (WalletShell), never a flow.
        WalletKey.Dock -> {}
    }
}

/** The flows that open a feature of their own: the browser, allowances, NFTs, staking. */
@Composable
private fun ExploreFlowScreen(
    key: WalletKey,
    store: WalletStore,
    app: AppViewModel,
) {
    val pop = app::pop
    when (key) {
        WalletKey.Browser -> {
            org.bramble.wallet.browser
                .BrowserScreen(store, back = pop)
        }

        WalletKey.Allowances -> {
            org.bramble.wallet.allowances
                .AllowancesScreen(store, viewActivity = app::showActivity, back = pop)
        }

        WalletKey.Nfts -> {
            org.bramble.wallet.nft
                .NftGalleryScreen(store, app::showActivity, pop)
        }

        WalletKey.Staking -> {
            org.bramble.wallet.staking
                .StakingScreen(store, viewActivity = app::showActivity, back = pop)
        }

        else -> {}
    }
}

/**
 * The Settings hub's own screens: accounts, network, appearance, security, reveal, remove, private
 * unlock, sites, shadow accounts.
 */
@Composable
private fun SettingsFlowScreen(
    key: WalletKey,
    store: WalletStore,
    pop: () -> Unit,
) {
    when (key) {
        WalletKey.ManageAccounts -> ManageAccountsScreen(store, back = pop)
        WalletKey.Network -> NetworkScreen(store, back = pop)
        WalletKey.Appearance -> AppearanceScreen(store, back = pop)
        WalletKey.Security -> SecurityScreen(store, back = pop)
        WalletKey.Reveal -> RevealScreen(store, back = pop)
        WalletKey.Remove -> RemoveWalletScreen(store, back = pop)
        WalletKey.PrivacyUnlock -> PrivacyUnlockScreen(store, back = pop)
        WalletKey.ConnectedSites -> ConnectedSitesScreen(store, back = pop)
        WalletKey.ShadowAccounts -> ShadowAccountsScreen(store, back = pop)
        else -> Unit
    }
}

/** The flows that act on the active account's portfolio: privacy, deployment, tokens. */
@Composable
private fun PortfolioFlowScreen(
    key: WalletKey,
    store: WalletStore,
    app: AppViewModel,
) {
    val pop = app::pop
    when (key) {
        WalletKey.Deploy -> {
            org.bramble.wallet.send
                .DeployAccountScreen(store, viewActivity = app::showActivity, back = pop)
        }

        is WalletKey.TokenDetail -> {
            org.bramble.wallet.portfolio.TokenDetailScreen(
                store,
                key.id,
                back = pop,
                send = { app.push(WalletKey.Send(it)) },
                swap = { app.push(WalletKey.Swap(it)) },
                journey = { token, unshield -> app.push(WalletKey.Privacy(token, unshield)) },
                stake = { app.push(WalletKey.Staking) },
            )
        }

        WalletKey.Tokens -> {
            org.bramble.wallet.portfolio.TokensScreen(
                store,
                back = pop,
                addToken = { app.push(WalletKey.AddToken) },
                discoverTokens = { app.push(WalletKey.DiscoverTokens) },
            )
        }

        WalletKey.AddToken -> {
            org.bramble.wallet.portfolio
                .AddTokenScreen(store, back = pop)
        }

        WalletKey.DiscoverTokens -> {
            org.bramble.wallet.portfolio
                .DiscoverTokensScreen(store, back = pop)
        }

        is WalletKey.Privacy -> {
            org.bramble.wallet.privacy
                .PrivacyJourneyScreen(
                    store,
                    chooseNetwork = { app.push(WalletKey.Network) },
                    back = pop,
                    viewActivity = app::showActivity,
                    token = key.token,
                    unshield = key.unshield,
                )
        }

        else -> {}
    }
}
