package org.bramble.wallet.portfolio

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch
import org.bramble.core.TokenBalance
import org.bramble.core.portfolioAmount
import org.bramble.core.tokenRowFiat
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSize
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTracking
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.EmptyState
import org.bramble.wallet.design.ErrorPanel
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.TokenMark
import org.bramble.wallet.design.textStyle

/**
 * Compose renderings of the portfolio hero and token list over [PortfolioStore], in the
 * design-mobile tokens. All text comes from the core. The Activity feed is `ActivityScreen.kt`.
 */
@Composable
fun PortfolioHeroSection(store: PortfolioStore) {
    val skin = LocalSkin.current
    Column(Modifier.fillMaxWidth().padding(top = BrambleSpace.md), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            store.hero.totalText ?: "—",
            color = skin.text,
            textAlign = TextAlign.Center,
            style = textStyle(BrambleTypeScale.portfolio, BrambleWeight.heavy, BrambleTracking.amount),
            modifier =
                Modifier.semantics {
                    contentDescription =
                        "Portfolio total ${store.hero.totalText ?: "unavailable"}"
                },
        )
        store.hero.delta?.let { delta ->
            Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
                Text(
                    delta.amountText,
                    color = if (delta.down) skin.danger else skin.positive,
                    style = textStyle(BrambleTypeScale.label, BrambleWeight.semibold),
                )
                Text(
                    delta.windowText,
                    color = skin.muted,
                    style = textStyle(BrambleTypeScale.label, BrambleWeight.medium),
                )
            }
        }
    }
}

/**
 * The balances as iOS `PortfolioTokens` draws them: a spinner until the first read lands, the
 * core's failure copy with a retry ([retry] reloads them), "No tracked balances" when nothing is
 * tracked, else the visible rows (STRK first, hidden and likely-spam off). Tapping a row opens its
 * detail through [open] with the row's token id; [manage] opens the token list. [privacyRow] sits
 * between the rows and "Manage tokens" (iOS `PortfolioHome` order).
 */
@Composable
fun PortfolioTokenList(
    store: PortfolioStore,
    open: (String) -> Unit,
    manage: () -> Unit,
    retry: suspend () -> Unit,
    privacyRow: @Composable () -> Unit = {},
) {
    val skin = LocalSkin.current
    val prices = store.priceView ?: store.emptyPrices
    val scope = rememberCoroutineScope()
    var retrying by remember { mutableStateOf(false) }
    Column {
        val error = store.balanceError
        when {
            error != null -> {
                Box(Modifier.padding(top = BrambleSpace.sm)) {
                    ErrorPanel(error, busy = retrying) {
                        scope.launch {
                            retrying = true
                            try {
                                retry()
                            } finally {
                                retrying = false
                            }
                        }
                    }
                }
            }

            store.balances == null -> {
                Box(Modifier.fillMaxWidth().padding(vertical = BrambleSpace.lg), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(
                        color = skin.muted,
                        strokeWidth = BrambleLayout.checkStroke,
                        modifier = Modifier.size(BrambleControl.icon),
                    )
                }
            }

            store.unified.isEmpty() -> {
                EmptyState("No tracked balances yet. Add or detect tokens to see them here.")
            }

            // Public and private summed per token (`unifiedHomeBalances`, docs/privacy.md §2.2).
            else -> {
                store.unified.forEachIndexed { offset, row ->
                    if (offset > 0) TokenDivider(skin.hairline)
                    PortfolioTokenRow(row.balance, prices) { open(row.balance.token.id) }
                }
            }
        }
        privacyRow()
        store.home
            ?.notShown
            ?.takeIf { it > 0u }
            ?.let { notShown ->
                MenuGroup {
                    MenuRow(
                        BrambleIconName.COINS,
                        "Manage tokens",
                        value = "$notShown not shown",
                        onClick = manage,
                    )
                }
            }
    }
}

@Composable
private fun PortfolioTokenRow(
    balance: TokenBalance,
    prices: org.bramble.core.PriceView,
    open: () -> Unit,
) {
    val skin = LocalSkin.current
    val fiat = tokenRowFiat(balance, prices)
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClickLabel = "Open ${balance.token.symbol}", role = Role.Button, onClick = open)
            .heightIn(
                min = BrambleSize.rowCompact,
            ).padding(horizontal = BrambleSpace.sm, vertical = BrambleSpace.md),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TokenMark(balance.token.address, balance.token.symbol)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(BrambleLayout.rowTextGap)) {
            Text(
                balance.token.symbol,
                color = skin.text,
                style = textStyle(BrambleTypeScale.row, BrambleWeight.semibold),
            )
            Text(
                portfolioAmount(balance.formatted),
                color = skin.muted,
                style = textStyle(BrambleTypeScale.body).copy(fontFeatureSettings = "tnum"),
            )
        }
        Column(
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(BrambleLayout.rowTextGap),
        ) {
            Text(fiat.valueText ?: "—", color = skin.text, style = textStyle(BrambleTypeScale.row, BrambleWeight.bold))
            fiat.change?.let {
                Text(
                    it.text,
                    Modifier.semantics { contentDescription = it.spoken },
                    color = if (it.up) skin.positive else skin.danger,
                    style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
                )
            }
        }
    }
}

@Composable
private fun TokenDivider(color: androidx.compose.ui.graphics.Color) {
    Box(Modifier.fillMaxWidth().height(BrambleLayout.hairline).background(color))
}
