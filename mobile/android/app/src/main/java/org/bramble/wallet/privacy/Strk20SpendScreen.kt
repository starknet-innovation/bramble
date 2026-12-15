package org.bramble.wallet.privacy

import android.app.Activity
import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import org.bramble.core.Strk20SpendReview
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.refreshBalances
import org.bramble.wallet.send.CopyableMessage
import org.bramble.wallet.send.Outcome
import org.bramble.wallet.send.RpcEndpoint
import org.bramble.wallet.send.SendCopy

/**
 * A private send or unshield, twin of the iOS `Strk20SpendView` (the extension's Send with a
 * private source): recipient, destination balance and amount, the preparing wait, the review, the
 * working wait, then the relay's answer. Send's copy for a private send, Unshield's when the value
 * returns to this account's public balance.
 */
@Composable
fun Strk20SpendScreen(
    store: WalletStore,
    model: Strk20Spend,
    leave: () -> Unit,
    viewActivity: () -> Unit,
) {
    val unshields = model.unshields
    when (val stage = model.stage) {
        SpendStage.Form -> {
            SpendForm(model, review = model::begin)
        }

        SpendStage.Proving -> {
            SpendBusy(if (unshields) PrivacyCopy.unshieldPreparing else SendCopy.preparing) {
                Liveness(null)
                PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
            }
        }

        is SpendStage.Review -> {
            SpendReviewCard(stage.review, model.accountAddress, unshields, edit = model::edit, confirm = model::submit)
        }

        SpendStage.Working -> {
            SpendBusy(if (unshields) PrivacyCopy.unshieldWorking else SendCopy.workingTitle) {}
        }

        is SpendStage.Submitted -> {
            SpendSubmitted(stage.hash, leave, viewActivity)
        }

        is SpendStage.Failure -> {
            SpendFailure(store, stage, model, leave = leave, viewActivity = viewActivity)
        }
    }
}

/** Send's pending receipt: the relay answered with a hash; Activity settles it. Shield shares it. */
@Composable
internal fun SpendSubmitted(
    hash: String,
    leave: () -> Unit,
    viewActivity: () -> Unit,
) {
    Outcome(
        BrambleIconName.REFRESH,
        LocalSkin.current.accent,
        SendCopy.pendingTitle,
        kicker = SendCopy.pendingKicker,
        message = SendCopy.pendingBody,
        detail = { Rows(listOf(SendCopy.transactionLabel to hash)) },
    ) {
        PillButton(SendCopy.viewActivity, icon = BrambleIconName.ACTIVITY, onClick = viewActivity)
        PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
    }
}

/** Not sent (Try again unless refused the same way again), or Status unknown with View activity. */
@Composable
private fun SpendFailure(
    store: WalletStore,
    stage: SpendStage.Failure,
    model: Strk20Spend,
    leave: () -> Unit,
    viewActivity: () -> Unit,
) {
    val skin = LocalSkin.current
    val failed = if (model.unshields) PrivacyCopy.unshieldFailed else PrivacyCopy.sendFailed
    Outcome(
        BrambleIconName.ALERT,
        if (stage.unknown) skin.warning else skin.danger,
        if (stage.unknown) PrivacyCopy.failureStatusUnknown else failed,
        detail = { CopyableMessage(store, stage.message, PrivacyCopy.failureCopyDetails) },
    ) {
        if (stage.unknown) {
            PillButton(PrivacyCopy.actionViewActivity, icon = BrambleIconName.ACTIVITY, onClick = viewActivity)
        } else if (stage.retry) {
            PillButton(PrivacyCopy.retry, onClick = model::edit)
        }
        PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
    }
}

/** "Send to", the destination balance switch, the amount, then "Review". */
@Composable
private fun SpendForm(
    model: Strk20Spend,
    review: () -> Unit,
) {
    val capabilities = PrivacyWrites.capabilities
    val unshields = model.unshields
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg)) {
        BrambleField(
            label = SendCopy.sendTo,
            placeholder = SendCopy.recipientPlaceholder,
            value = model.recipient,
            onValueChange = { model.recipient = it },
            kind = SecretKind.ADDRESS,
        )
        if (model.toPublic) {
            PillButton(
                PrivacyCopy.bucketToPrivate,
                kind = PillKind.SECONDARY,
                icon = BrambleIconName.LOCK,
                enabled = capabilities.canSendPrivately,
            ) { model.toPublic = false }
        } else {
            PillButton(PrivacyCopy.bucketToPublic, kind = PillKind.SECONDARY, enabled = capabilities.canUnshield) {
                model.toPublic = true
            }
        }
        BrambleField(
            label = if (unshields) PrivacyCopy.unshieldAmount else SendCopy.amountLabel,
            placeholder = model.token.symbol,
            value = model.amount,
            onValueChange = { model.amount = it },
            kind = SecretKind.AMOUNT,
        )
        PillButton(
            if (unshields) PrivacyCopy.unshieldReview else SendCopy.reviewLabel,
            enabled = model.amount.isNotEmpty() && model.recipient.isNotEmpty(),
            onClick = review,
        )
    }
}

/** A wait: spinner, title, then [footer]. */
@Composable
internal fun SpendBusy(
    title: String,
    footer: @Composable () -> Unit,
) {
    val skin = LocalSkin.current
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        CircularProgressIndicator(color = skin.text, modifier = Modifier.size(BrambleControl.hit))
        Text(
            title,
            color = skin.text,
            style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
            textAlign = TextAlign.Center,
        )
        footer()
    }
}

/**
 * The frozen review: the parties, the amount, the movement for an unshield, the fee the relay
 * withdraws from the private balance, what the route makes public, the note, then Confirm.
 */
@Composable
internal fun SpendReviewCard(
    review: Strk20SpendReview,
    /** This account, the "From" row. */
    sender: String,
    /** The review's kind is an unshield back to this account: Unshield's words, else Send's. */
    unshields: Boolean,
    edit: () -> Unit,
    /** The confirm control's verb when it does not send at once (a multisig's review signs it). */
    confirmLabel: String? = null,
    confirm: () -> Unit,
) {
    val skin = LocalSkin.current
    val words = SpendWords.forMode(unshields)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg)) {
        Text(
            words.title,
            color = skin.text,
            style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
        )
        Rows(
            listOfNotNull(
                SendCopy.fromRowLabel to sender,
                words.party to review.recipient,
                PrivacyCopy.reviewAmount to "${review.amount} ${review.tokenSymbol}",
                (PrivacyCopy.reviewMovement to "${PrivacyCopy.bucketPrivate} → ${PrivacyCopy.bucketPublic}")
                    .takeIf { unshields },
            ),
        )
        Eyebrow(PrivacyCopy.reviewCost)
        Rows(listOf(PrivacyCopy.feeFromPrivate to "${review.feeAmount} ${review.feeSymbol}"))
        Eyebrow(PrivacyCopy.reviewVisibility)
        Text(
            if (review.withdrawalIsPublic) PrivacyCopy.visibilityUnshield else PrivacyCopy.visibilityPrivateSend,
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
        Text(
            words.note,
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
        PillButton(confirmLabel ?: words.confirm, onClick = confirm)
        PillButton(SendCopy.back, kind = PillKind.SECONDARY, onClick = edit)
    }
}

/** The review's mode-dependent words: Unshield's for this account's public balance, else Send's. */
private data class SpendWords(
    val title: String,
    val party: String,
    val note: String,
    val confirm: String,
) {
    companion object {
        fun forMode(unshields: Boolean): SpendWords =
            if (unshields) {
                SpendWords(
                    PrivacyCopy.unshieldReviewTitle,
                    PrivacyCopy.reviewAccount,
                    PrivacyCopy.unshieldNote,
                    PrivacyCopy.unshieldConfirm,
                )
            } else {
                SpendWords(SendCopy.titleReview, SendCopy.toRowLabel, PrivacyCopy.sendNote, SendCopy.confirmLabel)
            }
    }
}

/**
 * The journey's frame around the store's spend ([openSpend]): the header, then the spend. Leaving
 * closes it, but not a recreation (rotation), which shows the same spend again; a confirmed spend
 * keeps settling in the store's scope either way.
 */
@Composable
fun SpendJourney(
    store: WalletStore,
    spend: Strk20Spend,
    back: () -> Unit,
    viewActivity: () -> Unit,
) {
    val activity = LocalContext.current as? Activity
    DisposableEffect(spend) {
        onDispose {
            if (activity?.isChangingConfigurations != true && store.spend === spend) {
                spend.close()
                store.spend = null
            }
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(PrivacyCopy.headerJourney, subtitle = spend.token.symbol, network = store.networkLabel, back = back)
        Strk20SpendScreen(store, spend, leave = back, viewActivity = viewActivity)
    }
}

/**
 * A private send or unshield of [tokenAddress] out of the active account's private balance; null
 * while locked or for a token this network does not bundle.
 */
fun WalletStore.makeSpend(tokenAddress: String): Strk20Spend? {
    val account = activeRecord
    val info = networkInfo
    val token = info.tokens.firstOrNull { it.address.equals(tokenAddress, ignoreCase = true) }
    if (account == null || token == null) return null
    val transport = rpc.transport
    val core = walletCore
    return Strk20Spend(
        token,
        account.address,
        appScope,
        prepare = { amount, recipient, toPublic ->
            if (toPublic) {
                core.prepareStrk20Unshield(account.id, token.address, amount, recipient)
            } else {
                core.prepareStrk20PrivateSend(account.id, token.address, amount, recipient)
            }
        },
        proof = {
            Strk20ProofDriver(
                RpcEndpoint(info, transport),
                info.network,
                { SystemClock.elapsedRealtime().toULong() },
            )
        },
        spent = {
            // Start the poll first: a screen that leaves cancels this callback at its next suspension.
            settlePrivacy()
            refreshPrivacy()
            refreshBalances()
        },
    )
}

/**
 * Opens a spend of [tokenAddress] on the store for the journey (token detail's Unshield), closing
 * any earlier one; none without the capability. The journey shows it at once: the token's private
 * line already proved registration.
 */
fun WalletStore.openSpend(tokenAddress: String) {
    spend?.close()
    spend = makeSpend(tokenAddress).takeIf { PrivacyWrites.capabilities.canUnshield }
}
