package org.bramble.wallet.privacy

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import org.bramble.core.DeploymentState
import org.bramble.core.DetailAction
import org.bramble.core.DetailSummary
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyState
import org.bramble.core.TokenDetailPrivacy
import org.bramble.core.tokenDetailPrivacy
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.textStyle

/**
 * The core's answer for [tokenAddress]'s private half on token detail (`tokenDetailPrivacy`),
 * from the store's real deployment judgement and privacy reading; a screen passes the [network]
 * [deployment] and privacy [reading] and [state] it collected.
 */
fun WalletStore.tokenDetailPrivacyFor(
    tokenAddress: String,
    network: NetworkId = this.network.value,
    deployment: DeploymentState = this.deployment.value,
    reading: PrivacyReading = privacy.reading.value,
    state: PrivacyState? = privacy.state.value,
): TokenDetailPrivacy = tokenDetailPrivacy(network, deployment, reading, tokenAddress, state)

/**
 * Token detail's private half, twin of the iOS `TokenPrivacySection`: the "Private balance" line
 * (amount, Try again, or "Register to start shielding") and the core's action. Shield (an
 * undeployed account, funded or not) and Go private open the journey, which names what is in the
 * way; the first Shield of a deployed, unregistered account and Shield and Unshield for a
 * registered one stay disabled while the core's capabilities say mobile cannot submit them.
 * [actions] (the token's Send) sit between the line and the action.
 */
@Composable
fun TokenPrivacySection(
    store: WalletStore,
    tokenAddress: String,
    journey: (token: String?, unshield: Boolean) -> Unit,
    actions: @Composable () -> Unit = {},
) {
    val skin = LocalSkin.current
    val network by store.network.collectAsState()
    val deployment by store.deployment.collectAsState()
    val reading by store.privacy.reading.collectAsState()
    val state by store.privacy.state.collectAsState()
    val detail = store.tokenDetailPrivacyFor(tokenAddress, network, deployment, reading, state)
    // Hands this token to the journey: its shield, or (spend) its unshield.
    val handOff = { spend: Boolean -> journey(tokenAddress, spend) }
    val open = { journey(null, false) }
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        DetailSummaryLine(store, detail.summary)
        // The token's own actions sit between its private line and the privacy action, as the
        // extension's `tokenActions` then `privacyActions`.
        actions()
        when (detail.action) {
            DetailAction.NONE -> {
                // Nothing to offer for this token here.
            }

            DetailAction.SHIELD -> {
                PillButton(PrivacyCopy.detailShield, icon = BrambleIconName.SHIELD, onClick = open)
            }

            DetailAction.GO_PRIVATE -> {
                PillButton(PrivacyCopy.detailGoPrivate, icon = BrambleIconName.SHIELD, onClick = open)
            }

            DetailAction.SHIELD_FIRST -> {
                val capabilities = PrivacyWrites.capabilities
                // The first shield also registers (the core's `activates`).
                PillButton(
                    PrivacyCopy.detailShieldFirst,
                    icon = BrambleIconName.SHIELD,
                    enabled = capabilities.canShield,
                    onClick = { handOff(false) },
                )
                if (!capabilities.canShield) {
                    Text(PrivacyCopy.unsupportedTitle, color = skin.muted, style = textStyle(BrambleTypeScale.label))
                }
            }

            DetailAction.SHIELD_UNSHIELD -> {
                val capabilities = PrivacyWrites.capabilities
                Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
                    PillButton(
                        PrivacyCopy.detailShield,
                        modifier = Modifier.weight(1f),
                        icon = BrambleIconName.SHIELD,
                        enabled = capabilities.canShield,
                        onClick = { handOff(false) },
                    )
                    PillButton(
                        PrivacyCopy.detailUnshield,
                        modifier = Modifier.weight(1f),
                        kind = PillKind.SECONDARY,
                        enabled = capabilities.canUnshield,
                        onClick = { handOff(true) },
                    )
                }
                if (!capabilities.canUnshield) {
                    Text(PrivacyCopy.unsupportedTitle, color = skin.muted, style = textStyle(BrambleTypeScale.label))
                }
            }
        }
    }
}

/** The summary line; Try again re-reads the private balances. */
@Composable
private fun DetailSummaryLine(
    store: WalletStore,
    summary: DetailSummary,
) {
    val scope = rememberCoroutineScope()
    when (summary) {
        is DetailSummary.None -> {
            // No private line for this token yet.
        }

        is DetailSummary.Retry -> {
            PrivateBalanceLine(
                PrivacyCopy.retry,
                muted = true,
                Modifier.clickable(role = Role.Button) { scope.launch { store.refreshPrivacy() } },
            )
        }

        is DetailSummary.RegisterToStart -> {
            PrivateBalanceLine(PrivacyCopy.registerToStart, muted = true)
        }

        is DetailSummary.NotOnThisNetwork -> {
            PrivateBalanceLine(PrivacyCopy.blockedNetworkTitle, muted = true)
        }

        is DetailSummary.OtherWallet -> {
            PrivateBalanceLine("${PrivacyCopy.otherWallet} ${PrivacyCopy.otherWalletNext}", muted = true)
        }

        is DetailSummary.Amount -> {
            PrivateBalanceLine(summary.text, muted = false)
        }
    }
}

/** The lock glyph, "Private balance" and the value, read as one element. */
@Composable
private fun PrivateBalanceLine(
    value: String,
    muted: Boolean,
    modifier: Modifier = Modifier,
) {
    val skin = LocalSkin.current
    Row(
        modifier.fillMaxWidth().heightIn(min = BrambleControl.hit).semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BrambleIcon(BrambleIconName.LOCK, skin.muted, BrambleLayout.detailIcon)
        Text(
            PrivacyCopy.privateBalance,
            color = skin.muted,
            style = textStyle(BrambleTypeScale.body),
            modifier = Modifier.weight(1f),
        )
        Text(
            value,
            color = if (muted) skin.muted else skin.text,
            style = textStyle(BrambleTypeScale.body, if (muted) BrambleWeight.regular else BrambleWeight.bold),
        )
    }
}
