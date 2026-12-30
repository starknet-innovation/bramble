package org.bramble.wallet.coordination

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.bramble.core.MultisigStrk20KeyStatus
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyRegistration
import org.bramble.core.privacyConfigured
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSize
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.TokenMark
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.privacy.PrivacyCopy

/**
 * A shared account's "Private balances" (`multisig-strk20-key-view.ts`), twin of the iOS
 * `MultisigStrk20Section`: the note that the viewing key reveals all of this multisig's private
 * activity, the key's status, the balances it reads, Create, Share and Drop, and while held the
 * private actions ([MultisigStrk20ActionsSection]). [model] decides;
 * this only draws. [scope] is the screen's, so work outlives a control leaving the composition.
 */
@Composable
internal fun MultisigStrk20Section(
    model: MultisigStrk20Key,
    network: NetworkInfo,
    address: String,
    scope: CoroutineScope,
) {
    val skin = LocalSkin.current
    val canWrite = strk20KeyWrites
    if (!strk20SectionShows(model.phase, privacyConfigured(network.network), canWrite)) return
    Column(
        Modifier
            .fillMaxWidth()
            .background(skin.panel, RoundedCornerShape(BrambleRadius.lg))
            .padding(BrambleSpace.lg)
            .semantics { contentDescription = MultisigSetupCopy.strk20Title },
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        Text(
            MultisigSetupCopy.strk20Title,
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.bold),
        )
        Caption(MultisigSetupCopy.strk20KeyNote)
        when (val phase = model.phase) {
            Strk20KeyPhase.Loading -> {
                StatusLine(MultisigSetupCopy.strk20Loading, StatusTone.MUTED)
            }

            Strk20KeyPhase.Failed -> {
                Retry(model, scope)
            }

            is Strk20KeyPhase.Ready -> {
                StatusLine(strk20KeyLine(phase.status, model.dropArmed), StatusTone.MUTED)
                if (phase.status == MultisigStrk20KeyStatus.HELD) {
                    Balances(model, scope)
                    MultisigStrk20ActionsSection(
                        model.actions,
                        model.balances.reading
                            .collectAsState()
                            .value,
                        address,
                        scope,
                    )
                }
                Controls(model, strk20KeyControls(phase.status, canWrite), scope)
            }
        }
        StatusLine(model.result, if (model.failed) StatusTone.DANGER else StatusTone.MUTED)
    }
}

/** The extension's `loadFailed` line, with the control it asks for. */
@Composable
private fun Retry(
    model: MultisigStrk20Key,
    scope: CoroutineScope,
) {
    StatusLine(MultisigSetupCopy.strk20LoadFailed, StatusTone.DANGER)
    PillButton(PrivacyCopy.retry, kind = PillKind.GHOST, icon = BrambleIconName.REFRESH) {
        scope.launch { model.load() }
    }
}

/** The read's tokens and their private amounts while registered; loading, or the retry. */
@Composable
private fun Balances(
    model: MultisigStrk20Key,
    scope: CoroutineScope,
) {
    val skin = LocalSkin.current
    val state by model.balances.state.collectAsState()
    when (
        model.balances.reading
            .collectAsState()
            .value
    ) {
        PrivacyReading.Loading -> {
            StatusLine(MultisigSetupCopy.strk20Loading, StatusTone.MUTED)
        }

        PrivacyReading.Failed -> {
            Retry(model, scope)
        }

        PrivacyReading.Settled(PrivacyRegistration.REGISTERED) -> {
            val rows =
                state
                    ?.balances
                    .orEmpty()
            if (rows.isEmpty()) return
            MenuGroup {
                rows.forEachIndexed { index, row ->
                    if (index > 0) MenuDivider()
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = BrambleSize.row)
                            .padding(horizontal = BrambleSpace.lg),
                        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TokenMark(row.tokenAddress, row.symbol)
                        Text(
                            row.symbol,
                            color = skin.text,
                            style = textStyle(BrambleTypeScale.row, BrambleWeight.medium),
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            "${row.formatted} ${row.symbol}",
                            color = skin.text,
                            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
                        )
                    }
                }
            }
        }

        else -> {}
    }
}

@Composable
private fun Controls(
    model: MultisigStrk20Key,
    controls: List<Strk20KeyControl>,
    scope: CoroutineScope,
) {
    if (controls.isEmpty()) return
    val idle = model.busy == null
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        controls.forEach { control ->
            val busy = model.busy == control
            val weighted = Modifier.weight(1f)
            when (control) {
                Strk20KeyControl.CREATE -> {
                    PillButton(
                        MultisigSetupCopy.strk20CreateKey,
                        weighted,
                        PillKind.SECONDARY,
                        busy = busy,
                        enabled = idle,
                    ) {
                        scope.launch { model.create() }
                    }
                }

                Strk20KeyControl.SHARE -> {
                    PillButton(
                        MultisigSetupCopy.strk20ShareKey,
                        weighted,
                        PillKind.SECONDARY,
                        BrambleIconName.SEND,
                        busy = busy,
                        enabled = idle,
                    ) { scope.launch { model.share() } }
                }

                Strk20KeyControl.DROP -> {
                    PillButton(
                        MultisigSetupCopy.strk20DropKey,
                        weighted,
                        PillKind.DANGER,
                        busy = busy,
                        enabled = idle,
                    ) {
                        scope.launch { model.drop() }
                    }
                }
            }
        }
    }
}
