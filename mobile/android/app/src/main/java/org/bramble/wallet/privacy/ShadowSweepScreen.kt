package org.bramble.wallet.privacy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import org.bramble.core.Strk20ShadowAccountEntry
import org.bramble.wallet.WalletStore
import org.bramble.wallet.browser.DappCopy
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.CopyableMessage
import org.bramble.wallet.send.Outcome
import org.bramble.wallet.send.SendCopy

/**
 * One scope's Check balances answer, twin of the iOS `ShadowBalancesList`: each listed shadow
 * account as `#nonce`, "Not deployed" where it is not, its address, its tracked balances or "No
 * tracked tokens", and Sweep while it holds one and private sends are on; then the recorded nonces
 * no anonymizer window can list. A refusal is its friendly line.
 */
@Composable
internal fun ShadowBalancesList(
    outcome: ShadowBalances.Outcome,
    canSweep: Boolean,
    sweep: (String) -> Unit,
) {
    val skin = LocalSkin.current
    val listed = outcome.listed
    if (listed == null) {
        Text(
            friendlyError(outcome.error ?: ShadowBalances.UNAVAILABLE),
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        listed.accounts.forEach { account -> ShadowAccountRow(account, canSweep) { sweep(account.nonce) } }
        ShadowBalances
            .unlisted(
                listed,
            )?.let { Text(it, color = skin.muted, style = textStyle(BrambleTypeScale.caption)) }
    }
}

@Composable
private fun ShadowAccountRow(
    account: Strk20ShadowAccountEntry,
    canSweep: Boolean,
    sweep: () -> Unit,
) {
    val skin = LocalSkin.current
    val caption = textStyle(BrambleTypeScale.caption)
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xxs)) {
        Column(
            Modifier.semantics(mergeDescendants = true) {},
            verticalArrangement = Arrangement.spacedBy(BrambleSpace.xxs),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
                Text(
                    ShadowBalances.label(account.nonce),
                    color = skin.text,
                    style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
                )
                if (!account.deployed) Text(DappCopy.shadowAccountsUndeployed, color = skin.muted, style = caption)
            }
            SelectionContainer {
                Text(account.address, color = skin.muted, style = textStyle(BrambleTypeScale.mono, mono = true))
            }
            Text(ShadowBalances.holdings(account), color = skin.muted, style = caption)
        }
        if (canSweep && account.balances.isNotEmpty()) {
            PillButton(DappCopy.shadowAccountsSweep, kind = PillKind.SECONDARY, onClick = sweep)
        }
    }
}

/**
 * A shadow account's sweep, twin of the iOS `ShadowSweepView`: the preparing wait, the extension's
 * review sentences and "Confirm sweep", the working wait, then the relay's answer. An unknown
 * outcome points at Activity; Settings' "Unlock private transactions" handles a write that never
 * settles.
 */
@Composable
internal fun ShadowSweepScreen(
    store: WalletStore,
    model: Strk20Sweep,
    viewActivity: () -> Unit,
    leave: () -> Unit,
) {
    val skin = LocalSkin.current
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(DappCopy.shadowAccountsSweep, network = store.networkLabel, back = leave)
        when (val stage = model.stage) {
            SweepStage.Proving -> {
                SpendBusy(SendCopy.preparing) {}
            }

            is SweepStage.Review -> {
                stage.lines.forEach { StatusLine(it) }
                PillButton(DappCopy.shadowAccountsConfirmSweep, icon = BrambleIconName.CHECK, onClick = model::submit)
                PillButton(DappCopy.signDeny, kind = PillKind.SECONDARY, onClick = leave)
            }

            SweepStage.Working -> {
                SpendBusy(SendCopy.titleConfirming) {}
            }

            is SweepStage.Submitted -> {
                Outcome(
                    BrambleIconName.REFRESH,
                    skin.accent,
                    DappCopy.shadowAccountsSweepSent,
                    kicker = SendCopy.pendingKicker,
                    detail = { Rows(listOf(SendCopy.transactionLabel to stage.hash)) },
                ) {
                    PillButton(SendCopy.viewActivity, icon = BrambleIconName.ACTIVITY, onClick = viewActivity)
                    PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
                }
            }

            is SweepStage.Failure -> {
                Outcome(
                    BrambleIconName.ALERT,
                    if (stage.unknown) skin.warning else skin.danger,
                    if (stage.unknown) PrivacyCopy.failureStatusUnknown else PrivacyCopy.sendFailed,
                    detail = { CopyableMessage(store, stage.message, PrivacyCopy.failureCopyDetails) },
                ) {
                    if (stage.unknown) {
                        PillButton(
                            PrivacyCopy.actionViewActivity,
                            icon = BrambleIconName.ACTIVITY,
                            onClick = viewActivity,
                        )
                    }
                    PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
                }
            }
        }
    }
}
