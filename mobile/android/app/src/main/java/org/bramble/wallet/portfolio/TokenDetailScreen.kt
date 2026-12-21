package org.bramble.wallet.portfolio

import androidx.compose.foundation.Canvas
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.clearAndSetSemantics
import org.bramble.core.AccountRecord
import org.bramble.core.NetworkInfo
import org.bramble.core.Sparkline
import org.bramble.core.SparklineTrend
import org.bramble.core.TokenConfig
import org.bramble.core.compactAmount
import org.bramble.core.fiatValueText
import org.bramble.core.formatFiat
import org.bramble.core.tokenSparkline
import org.bramble.wallet.FeatureFlagStore
import org.bramble.wallet.WalletStore
import org.bramble.wallet.canStake
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSize
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTracking
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.privacy.TokenPrivacySection
import org.bramble.wallet.send.Receipt
import org.bramble.wallet.staking.StakingCopy
import org.bramble.wallet.swap.SwapCopy
import org.bramble.wallet.ui.CopyButton
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.collectEnabled
import org.bramble.wallet.ui.collectNetworkInfo
import org.bramble.wallet.ui.collectNetworkLabel
import org.bramble.wallet.ui.collectTracked
import org.bramble.wallet.ui.shortAddress

/** The core's sparkline view box (`tokenSparkline` points are in 100 x 32 units). */
private const val SPARKLINE_WIDTH = 100.0
private const val SPARKLINE_HEIGHT = 32.0

/**
 * `tokenDetailFlow`, port of the iOS `TokenDetailView`: price with the 7-day sparkline, the
 * balance, the token's Send (opening Send on this token, [send] with its address; shown only
 * where the Send journey can carry it), the private half of this token ([TokenPrivacySection],
 * from the core's `tokenDetailPrivacy` over the real deployment state), and the contract receipt.
 * [stake] opens staking for STRK where the core's policy has it on (`canStakeToken`).
 * Swap ([swap] with its id) is offered unless the remote swap kill switch is on. [tokenId] names a tracked token;
 * one no longer tracked (a lock, a network switch) returns to the shell.
 */
@Composable
fun TokenDetailScreen(
    store: WalletStore,
    tokenId: String,
    back: () -> Unit,
    send: (String) -> Unit,
    swap: (String) -> Unit = {},
    journey: (token: String?, unshield: Boolean) -> Unit,
    stake: () -> Unit = {},
) {
    val portfolio = store.portfolio
    val token = portfolio.collectTracked().firstOrNull { it.token.id == tokenId }?.token
    if (token == null) {
        LaunchedEffect(Unit) { back() }
        return
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(token.symbol, subtitle = token.name, network = store.collectNetworkLabel(), back = back)
        PriceSection(portfolio, token)
        BalanceSection(portfolio, token)
        val active = store.collectAccounts().active
        val network = store.collectNetworkInfo()
        TokenPrivacySection(store, token.address, journey = journey) {
            if (canSend(active, network, token.address)) {
                PillButton("Send", icon = BrambleIconName.SEND) { send(token.address) }
            }
            if (store.flags.collectEnabled(FeatureFlagStore.SWAP, network.network)) {
                PillButton(
                    SwapCopy.homeAction,
                    kind = PillKind.SECONDARY,
                    icon = BrambleIconName.SWAP,
                ) { swap(token.id) }
            }
            // `canStakeToken`: STRK by address where the core's policy has staking on.
            if (canStake(active, network, token.address)) {
                PillButton(
                    StakingCopy.actionStake,
                    kind = PillKind.SECONDARY,
                    icon = BrambleIconName.TRENDING_UP,
                    onClick = stake,
                )
            }
        }
        ContractSection(store, token)
        Spacer(Modifier.height(BrambleSpace.lg))
    }
}

/** The fiat price, the 7-day sparkline (or why there is none), and the source note. */
@Composable
private fun PriceSection(
    portfolio: PortfolioStore,
    token: TokenConfig,
) {
    val skin = LocalSkin.current
    val prices by portfolio.priceView.collectAsState()
    val currency by portfolio.currency.collectAsState()
    var points by remember(token.id) { mutableStateOf(emptyList<Double>()) }
    LaunchedEffect(token.id) { points = portfolio.chart(token) }
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        Eyebrow("Price")
        Text(
            prices.price(token)?.let { formatFiat(it, currency) } ?: "Unavailable",
            color = skin.text,
            style =
                textStyle(BrambleTypeScale.amount, BrambleWeight.heavy, BrambleTracking.display)
                    .copy(fontFeatureSettings = "tnum"),
        )
        val line = tokenSparkline(points)
        if (line != null) SparklineChart(line) else StatusLine("Price history unavailable.")
        Text(
            "7-day price from CoinGecko. Shown for information only.",
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
    }
}

/** The core's sparkline polyline, scaled from its view box to the full width. */
@Composable
private fun SparklineChart(line: Sparkline) {
    val skin = LocalSkin.current
    val color =
        when (line.trend) {
            SparklineTrend.UP -> skin.positive
            SparklineTrend.DOWN -> skin.danger
            SparklineTrend.FLAT -> skin.muted
        }
    Canvas(Modifier.fillMaxWidth().height(BrambleSize.sparkline).clearAndSetSemantics {}) {
        val path = Path()
        line.points.forEachIndexed { index, point ->
            val at =
                Offset(
                    (point.x / SPARKLINE_WIDTH * size.width).toFloat(),
                    (point.y / SPARKLINE_HEIGHT * size.height).toFloat(),
                )
            if (index == 0) path.moveTo(at.x, at.y) else path.lineTo(at.x, at.y)
        }
        drawPath(
            path,
            color,
            style = Stroke(BrambleLayout.sparklineStroke.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}

/** "Your balance": the loaded public amount and its fiat value. */
@Composable
private fun BalanceSection(
    portfolio: PortfolioStore,
    token: TokenConfig,
) {
    val skin = LocalSkin.current
    val held =
        portfolio.balances
            .collectAsState()
            .value
            .balance(token)
    val prices by portfolio.priceView.collectAsState()
    val currency by portfolio.currency.collectAsState()
    val fiat = held?.let { fiatValueText(it.formatted, prices.price(token), currency) }
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
        Eyebrow("Your balance")
        Text(
            "${held?.let { compactAmount(it.formatted, null) } ?: "0"} ${token.symbol}",
            color = skin.text,
            style = textStyle(BrambleTypeScale.row, BrambleWeight.bold).copy(fontFeatureSettings = "tnum"),
        )
        if (fiat != null) Text(fiat, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
    }
}

/**
 * Whether the active account can open Send on [tokenAddress]: a token the Send journey offers
 * (this network's own tokens).
 */
private fun canSend(
    active: AccountRecord?,
    network: NetworkInfo,
    tokenAddress: String,
): Boolean = active != null && network.tokens.any { it.address == tokenAddress }

/** The contract receipt: address (with its copy control), symbol, decimals, network. */
@Composable
private fun ContractSection(
    store: WalletStore,
    token: TokenConfig,
) {
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        Eyebrow("Contract")
        Receipt(
            listOf(
                "Address" to shortAddress(token.address),
                "Symbol" to token.symbol,
                "Decimals" to token.decimals.toString(),
                "Network" to store.collectNetworkLabel(),
            ),
        ) { index -> if (index == 0) CopyButton(store, token.address, "Copy token address") }
    }
}
