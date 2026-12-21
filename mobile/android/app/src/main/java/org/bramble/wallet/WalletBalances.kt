package org.bramble.wallet

import org.bramble.core.BalanceView
import org.bramble.core.TokenInfo
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.portfolio.rawBalances

// Balances for display, from the portfolio's one balance read (`PortfolioStore`); the store no
// longer reads STRK/ETH on its own.

/**
 * Base-unit balance of a network token formatted for display, or null until it has loaded. A screen
 * passes the portfolio's [balances] it collected.
 */
fun WalletStore.amount(
    token: TokenInfo,
    balances: BalanceView? = portfolio.balances.value,
): String? {
    val raw = balances.rawBalances(networkInfo)[token.symbol] ?: return null
    return runCatching { formatTokenAmount(raw, token.decimals, 4u) }.getOrNull()
}

/**
 * `strkAvailableForFees`: null until the public balances have loaded (privacy gates). A screen
 * passes the portfolio's [balances] it collected.
 */
fun WalletStore.strkFunded(balances: BalanceView? = portfolio.balances.value): Boolean? =
    balances.rawBalances(networkInfo)["STRK"]?.let { it.trimStart('0').isNotEmpty() }
