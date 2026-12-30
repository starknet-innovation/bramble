package org.bramble.wallet.portfolio

import org.bramble.core.BalanceHealth
import org.bramble.core.BalanceView
import org.bramble.core.NetworkInfo
import org.bramble.core.PriceView
import org.bramble.core.TokenBalance
import org.bramble.core.TokenConfig
import org.bramble.core.TrackedToken
import org.bramble.core.networkDataIssue
import org.bramble.core.tokenConfigId

// Pure reads over the portfolio's published values (#1251): a screen passes what it collected from
// [PortfolioStore]'s flows; non-Compose code reads the store's current values.

/** The addresses of the [tracked] tokens hidden from Home ([PortfolioStore.hiddenTokenAddresses]). */
fun hiddenTokenAddresses(tracked: List<TrackedToken>): List<String> =
    tracked.filter { it.hiddenFromHome }.map { it.token.address }

/**
 * The core's one-line data-health notice for Home over the portfolio's [balanceError], [balances]
 * and [priceView] (balances and prices), or null when healthy.
 */
fun portfolioIssue(
    balanceError: String?,
    balances: BalanceView?,
    priceView: PriceView?,
): String? {
    val health =
        when {
            balanceError != null -> BalanceHealth.Failed
            balances != null -> BalanceHealth.Loaded(balances.stale, balances.fetchedAtMs)
            else -> BalanceHealth.Loading
        }
    return networkDataIssue(health, priceView)
}

/** Base units per symbol of the network's own tokens, for Send's checks; empty until loaded. */
fun PortfolioStore.rawBalances(network: NetworkInfo): Map<String, String> = balances.value.rawBalances(network)

/** [PortfolioStore.rawBalances] over these [balances][PortfolioStore.balances], for a screen that collected them. */
fun BalanceView?.rawBalances(network: NetworkInfo): Map<String, String> {
    val loaded = this ?: return emptyMap()
    return network.tokens
        .mapNotNull { token ->
            val id = tokenConfigId(network.network, token.symbol, token.address)
            loaded.balances.firstOrNull { it.token.id == id }?.let { token.symbol to it.balance }
        }.toMap()
}

/** The current fiat price of [token] in these prices' display currency ([PortfolioStore.priceView]), or null. */
fun PriceView?.price(token: TokenConfig): Double? = this?.prices?.firstOrNull { it.address == token.address }?.value

/** The loaded balance of [token] in these balances ([PortfolioStore.balances]), or null until they have loaded. */
fun BalanceView?.balance(token: TokenConfig): TokenBalance? = this?.balances?.firstOrNull { it.token.id == token.id }
