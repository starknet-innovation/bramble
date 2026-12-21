package org.bramble.wallet.browser

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.window.SecureFlagPolicy
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.bramble.core.DappCard
import org.bramble.core.NetworkId
import org.bramble.core.supportedNetworks
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.portfolio.tokensChanged
import org.bramble.wallet.refreshAfterDappSwitch
import org.bramble.wallet.ui.collectAccounts

/** Network and token cards use core's reviewed network and token metadata. */
@Composable
internal fun AssetOrNetworkSheet(
    store: WalletStore,
    bridge: BrowserBridge,
    card: DappRequestSink.Card,
    leave: () -> Unit,
) {
    val sink = bridge.sink
    val decline = { bridge.deliver(sink.deny(card)) }
    val allowed = approvalArmed(card.id) && !card.blocked && !store.busy.collectAsState().value
    when (val kind = card.kind) {
        is DappCard.SwitchChain -> {
            DappApprovalSheet(card, DappCopy.switchTitle) {
                StatusLine(networkName(kind.network))
                DappApprovalActions(
                    DappCopy.switchAction,
                    allowed &&
                        store.collectAccounts().active != null,
                    decline,
                ) {
                    val replies =
                        sink.decisions.switchChain(card) {
                            store.appScope.launch { store.refreshAfterDappSwitch() }
                        }
                    bridge.deliver(replies)
                }
                LeaveSite(leave)
            }
        }

        is DappCard.WatchAsset -> {
            DappApprovalSheet(card, DappCopy.watchTitle) {
                StatusLine("${kind.token.name} (${kind.token.symbol})")
                StatusLine(networkName(kind.token.network))
                DappAddress(kind.token.address)
                if (kind.alreadyTracked) {
                    StatusLine(DappCopy.watchAlreadyTracked)
                    PillButton(DappCopy.closeRequest, kind = PillKind.SECONDARY, onClick = decline)
                } else {
                    DappApprovalActions(DappCopy.watchAction, allowed, decline) {
                        bridge.deliver(sink.decisions.watchAsset(card, store.portfolio::tokensChanged))
                        store.appScope.launch { store.portfolio.refresh(force = true) }
                    }
                }
                LeaveSite(leave)
            }
        }

        else -> {
            // Other kinds have dedicated sheets.
        }
    }
}

/** Shared scrollable shell for the new core approval cards. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DappApprovalSheet(
    card: DappRequestSink.Card,
    title: String?,
    content: @Composable () -> Unit,
) {
    val skin = LocalSkin.current
    ModalBottomSheet(
        onDismissRequest = {},
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { false }),
        shape = RoundedCornerShape(topStart = BrambleRadius.xl, topEnd = BrambleRadius.xl),
        containerColor = skin.panel,
        contentColor = skin.text,
        properties =
            ModalBottomSheetProperties(
                securePolicy = SecureFlagPolicy.Inherit,
                shouldDismissOnBackPress = false,
            ),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = BrambleSpace.xl, vertical = BrambleSpace.md),
            verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
        ) {
            title?.let { Eyebrow(it) }
            DappAddress(card.origin)
            card.warnings.forEach { StatusLine(it, if (card.blocked) StatusTone.DANGER else StatusTone.MUTED) }
            content()
        }
    }
}

@Composable
internal fun DappAddress(text: String) {
    Text(
        text,
        color = LocalSkin.current.text,
        style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold, mono = true),
    )
}

@Composable
internal fun DappApprovalActions(
    label: String,
    enabled: Boolean,
    decline: () -> Unit,
    approve: () -> Unit,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        PillButton(DappCopy.signDeny, kind = PillKind.SECONDARY, onClick = decline)
        PillButton(label, icon = BrambleIconName.CHECK, enabled = enabled, onClick = approve)
    }
}

@Composable
internal fun LeaveSite(leave: () -> Unit) {
    PillButton(DappCopy.leaveSite, Modifier.fillMaxWidth(), kind = PillKind.GHOST, onClick = leave)
}

internal fun networkName(network: NetworkId): String = supportedNetworks().first { it.network == network }.name

/** Matches the existing connect and sign sheets' delay before a positive action. */
@Composable
internal fun approvalArmed(id: String): Boolean {
    var armed by remember(id) { mutableStateOf(false) }
    LaunchedEffect(id) {
        delay(APPROVAL_ARM_MS)
        armed = true
    }
    return armed
}

private const val APPROVAL_ARM_MS = 500L
