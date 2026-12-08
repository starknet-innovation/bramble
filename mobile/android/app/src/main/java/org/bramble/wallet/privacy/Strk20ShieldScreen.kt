package org.bramble.wallet.privacy

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch
import org.bramble.core.FeeAffordability
import org.bramble.core.Strk20ShieldReview
import org.bramble.core.Strk20SponsoredShieldReview
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.send.CopyableMessage
import org.bramble.wallet.send.Outcome
import org.bramble.wallet.send.RisksPanel
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.reviewRisks

/**
 * A shield, self-paid or sponsored, twin of the iOS `Strk20ShieldView` (the extension's Send in shield mode):
 * the amount, the proving wait, "Review shield", the working wait, then the receipt.
 */
@Composable
fun Strk20ShieldScreen(
    store: WalletStore,
    model: Strk20Shield,
    leave: () -> Unit,
    viewActivity: () -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    when (val stage = model.stage) {
        ShieldStage.Amount -> {
            AmountForm(model) { scope.launch { model.review() } }
        }

        ShieldStage.Proving -> {
            Busy(PrivacyCopy.shieldPreparing) {
                Liveness(model.progress)
                PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
            }
        }

        is ShieldStage.Review -> {
            ShieldReviewCard(stage.review, edit = model::edit) { scope.launch { model.confirm() } }
        }

        is ShieldStage.SponsoredReview -> {
            SponsoredShieldReviewCard(stage.review, edit = model::edit) { scope.launch { model.confirm() } }
        }

        ShieldStage.Working -> {
            Busy(PrivacyCopy.shieldWorking) {}
        }

        is ShieldStage.Submitted -> {
            SpendSubmitted(stage.hash, leave, viewActivity)
        }

        is ShieldStage.Success -> {
            Outcome(BrambleIconName.CHECK, skin.positive, PrivacyCopy.shieldSuccess, message = stage.receipt) {
                PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
                PillButton(
                    PrivacyCopy.actionViewActivity,
                    kind = PillKind.SECONDARY,
                    icon = BrambleIconName.ACTIVITY,
                    onClick = viewActivity,
                )
            }
        }

        is ShieldStage.Failure -> {
            Outcome(
                BrambleIconName.ALERT,
                if (stage.unknown) skin.warning else skin.danger,
                if (stage.unknown) PrivacyCopy.failureStatusUnknown else PrivacyCopy.shieldFailed,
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
    }
}

/** The amount in token units, then "Review shield". */
@Composable
private fun AmountForm(
    model: Strk20Shield,
    review: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg)) {
        BrambleField(
            label = PrivacyCopy.shieldAmount,
            placeholder = model.token.symbol,
            value = model.amount,
            onValueChange = { model.amount = it },
            kind = SecretKind.AMOUNT,
        )
        PillButton(
            PrivacyCopy.shieldReview,
            icon = BrambleIconName.SHIELD,
            enabled = model.amount.isNotEmpty(),
            onClick = review,
        )
    }
}

/** A wait: spinner, title, then [footer]. */
@Composable
private fun Busy(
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

/** "Review shield": amount, the activation panel when this shield also registers, Cost, the note, Confirm. */
@Composable
private fun ShieldReviewCard(
    review: Strk20ShieldReview,
    edit: () -> Unit,
    confirm: () -> Unit,
) {
    val skin = LocalSkin.current
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg)) {
        Text(
            PrivacyCopy.shieldReviewTitle,
            color = skin.text,
            style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
        )
        Rows(listOf(PrivacyCopy.reviewAmount to "${review.amount} ${review.tokenSymbol}"))
        if (review.activates) {
            Text(PrivacyCopy.reviewRegistrationPublic, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        }
        Eyebrow(PrivacyCopy.reviewCost)
        Rows(
            listOfNotNull(
                PrivacyCopy.reviewMaxFee to (review.transaction.fee?.display ?: PrivacyCopy.reviewUnavailable),
                strkFromFri(review.poolFeeFri)?.let {
                    PrivacyCopy.reviewPoolFee to
                        PrivacyCopy.reviewPoolFeeValue.replace("{amount}", it)
                },
            ),
        )
        if (review.transaction.affordability == FeeAffordability.INSUFFICIENT) {
            Text(SendCopy.shortfall, color = skin.warning, style = textStyle(BrambleTypeScale.caption))
        }
        RisksPanel(reviewRisks(review.transaction))
        Text(PrivacyCopy.shieldNote, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        PillButton(
            PrivacyCopy.shieldConfirm,
            icon = BrambleIconName.SHIELD,
            enabled = review.transaction.canConfirm,
            onClick = confirm,
        )
        PillButton(SendCopy.back, kind = PillKind.SECONDARY, onClick = edit)
    }
}

/**
 * The sponsored "Review shield" (`transfer-review-routes.ts`, `sponsoredFeeHtml`): the same card
 * with a Cost box that attributes every charge to the sponsor, so "free" never hides one.
 */
@Composable
private fun SponsoredShieldReviewCard(
    review: Strk20SponsoredShieldReview,
    edit: () -> Unit,
    confirm: () -> Unit,
) {
    val skin = LocalSkin.current
    val paid = { amount: String ->
        PrivacyCopy.feeAmountPaidBy.replace("{amount}", amount).replace("{sponsor}", review.sponsor)
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg)) {
        Text(
            PrivacyCopy.shieldReviewTitle,
            color = skin.text,
            style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
        )
        Rows(listOf(PrivacyCopy.reviewAmount to "${review.amount} ${review.tokenSymbol}"))
        if (review.activates) {
            Text(PrivacyCopy.reviewRegistrationPublic, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        }
        Eyebrow(PrivacyCopy.reviewCost)
        Rows(
            listOfNotNull(
                PrivacyCopy.feeFee to PrivacyCopy.feePaidBy.replace("{sponsor}", review.sponsor),
                strkFromFri(review.poolFeeFri)?.let { PrivacyCopy.feePool to paid(it) },
                review.estimatedNetworkFeeFri?.let(::strkFromFri)?.let { PrivacyCopy.feeEstimated to paid(it) },
            ),
        )
        Text(PrivacyCopy.shieldNote, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        PillButton(PrivacyCopy.shieldConfirm, icon = BrambleIconName.SHIELD, onClick = confirm)
        PillButton(SendCopy.back, kind = PillKind.SECONDARY, onClick = edit)
    }
}
