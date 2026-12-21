package org.bramble.wallet.privacy

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import org.bramble.core.InternalException
import org.bramble.core.Strk20ProofException
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.panelShape
import org.bramble.wallet.ui.collectNetworkLabel

/**
 * "Unlock private transactions" (the extension's `privacy-unlock.ts`, mc-wallet 668), twin of the
 * iOS `PrivacyUnlockView`. Private actions on this account pause while an earlier private
 * transaction's outcome is unknown; this clears that pause on purpose, after saying the earlier
 * transaction could still go through. A refusal is a toast and leaves the pause.
 */
@Composable
fun PrivacyUnlockScreen(
    store: WalletStore,
    back: () -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var result by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        FlowHeader(PrivacyCopy.unlockTitle, network = store.collectNetworkLabel(), back = back)
        Text(PrivacyCopy.unlockBody, color = skin.text, style = textStyle(BrambleTypeScale.body))
        Row(
            Modifier.fillMaxWidth().background(skin.panel, panelShape).padding(BrambleSpace.lg),
            horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
        ) {
            BrambleIcon(BrambleIconName.ALERT, skin.warning, BrambleLayout.detailIcon)
            Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
                Text(
                    PrivacyCopy.unlockRiskTitle,
                    color = skin.text,
                    style = textStyle(BrambleTypeScale.body, BrambleWeight.bold),
                )
                Text(PrivacyCopy.unlockRisk, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
            }
        }
        PillButton(PrivacyCopy.unlockConfirm, kind = PillKind.DANGER, busy = busy) {
            busy = true
            scope.launch {
                result =
                    try {
                        when (store.unlockPendingPrivateWrite()) {
                            true -> PrivacyCopy.unlockDone
                            false -> PrivacyCopy.unlockNone
                            null -> null.also { store.showToast(PrivacyCopy.unlockFailed) }
                        }
                    } catch (refused: Strk20ProofException) {
                        null.also { store.showToast(unlockRefusal(refused)) }
                    } catch (failed: InternalException) {
                        null.also { store.showToast(friendlyError(failed.message.orEmpty(), PrivacyCopy.unlockFailed)) }
                    }
                busy = false
            }
        }
        result?.let {
            Text(
                it,
                color = skin.text,
                style = textStyle(BrambleTypeScale.body),
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        }
    }
}

/** The extension's toast for a refused unlock: its catalog's line for the refusal, else "Private unlock failed". */
private fun unlockRefusal(error: Strk20ProofException): String =
    rawStrk20Refusal(error)?.let { friendlyError(it, PrivacyCopy.unlockFailed) } ?: PrivacyCopy.unlockFailed
