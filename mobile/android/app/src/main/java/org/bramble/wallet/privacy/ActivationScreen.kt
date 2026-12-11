package org.bramble.wallet.privacy

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.bramble.core.Strk20Phase
import org.bramble.core.Strk20Progress
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Disclosure
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.Medallion
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.TaskList
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.send.CopyableMessage
import org.bramble.wallet.send.Outcome
import org.bramble.wallet.ui.shortAddress

/** Seconds per minute, for the liveness line's elapsed time. */
private const val SECONDS_PER_MINUTE = 60L

/** The liveness line ticks once a second. */
private const val TICK_MS = 1_000L

/**
 * Activation's stages, twin of the iOS `ActivationView`: the proving wait, the activate review,
 * the working wait, and the outcome. Copy is the extension's, byte for byte ([PrivacyCopy]).
 */
@Composable
fun ActivationScreen(
    store: WalletStore,
    model: Strk20Activation,
    leave: () -> Unit,
    viewActivity: () -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    when (val stage = model.stage) {
        ActivationStage.Proving -> {
            Wait(PrivacyCopy.provingTitle, PrivacyCopy.provingBody, provingTasks, active = 1) {
                Liveness(model.progress)
                PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
            }
        }

        is ActivationStage.Review -> {
            ActivationReviewCard(stage.review) { scope.launch { model.confirm() } }
        }

        ActivationStage.Working -> {
            Wait(PrivacyCopy.workingTitle, PrivacyCopy.workingBody, workingTasks, active = 1) {
                Text(PrivacyCopy.provingHint, color = skin.muted, style = textStyle(BrambleTypeScale.label))
            }
        }

        ActivationStage.Success -> {
            Outcome(
                BrambleIconName.CHECK,
                skin.positive,
                PrivacyCopy.successTitle,
                message = PrivacyCopy.successBody.replace("{symbol}", "STRK"),
            ) {
                PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
                PillButton(
                    PrivacyCopy.actionViewActivity,
                    kind = PillKind.SECONDARY,
                    icon = BrambleIconName.ACTIVITY,
                    onClick = viewActivity,
                )
            }
        }

        is ActivationStage.Failure -> {
            Outcome(
                BrambleIconName.ALERT,
                if (stage.unknown) skin.warning else skin.danger,
                if (stage.unknown) PrivacyCopy.failureStatusUnknown else PrivacyCopy.failureNotCompleted,
                detail = { CopyableMessage(store, stage.message, PrivacyCopy.failureCopyDetails) },
            ) {
                if (stage.unknown) {
                    PillButton(PrivacyCopy.actionViewActivity, icon = BrambleIconName.ACTIVITY, onClick = viewActivity)
                } else if (stage.retry) {
                    Text(
                        PrivacyCopy.failureNoRetry,
                        color = skin.muted,
                        style = textStyle(BrambleTypeScale.label),
                        textAlign = TextAlign.Center,
                    )
                    PillButton(PrivacyCopy.retry) { scope.launch { model.start() } }
                }
                PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = leave)
            }
        }
    }
}

private val provingTasks =
    listOf(
        PrivacyCopy.preparingTask1,
        PrivacyCopy.preparingTask2,
        PrivacyCopy.preparingTask3,
        PrivacyCopy.preparingTask4,
    )

private val workingTasks =
    listOf(
        PrivacyCopy.taskReviewComplete,
        PrivacyCopy.taskGenerateAndAuthorize,
        PrivacyCopy.preparingTask4,
        PrivacyCopy.taskDiscoverBalance,
    )

/** A privacy wait: spinner, heading, body, the task list, then [footer]. */
@Composable
private fun Wait(
    title: String,
    body: String,
    tasks: List<String>,
    active: Int,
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
        Text(body, color = skin.muted, style = textStyle(BrambleTypeScale.body), textAlign = TextAlign.Center)
        TaskList(tasks, active = active)
        footer()
    }
}

/** `privacyLivenessText`: the phase and elapsed time once the core reports one, then the hint. */
@Composable
internal fun Liveness(progress: Strk20Progress?) {
    val started = remember { SystemClock.elapsedRealtime() }
    var now by remember { mutableLongStateOf(started) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(TICK_MS)
            now = SystemClock.elapsedRealtime()
        }
    }
    Text(
        livenessText(progress, (now - started) / TICK_MS, PrivacyCopy.provingHint),
        color = LocalSkin.current.muted,
        style = textStyle(BrambleTypeScale.label),
        textAlign = TextAlign.Center,
    )
}

/** `privacyLivenessText`, over whole elapsed seconds. */
fun livenessText(
    progress: Strk20Progress?,
    seconds: Long,
    hint: String,
): String =
    progress?.let { PrivacyCopy.liveness.replace("{progress}", progressText(it, seconds)).replace("{hint}", hint) }
        ?: hint

/** `preparationProgressText`, e.g. "Proving (attempt 2 of 3) · 1 min 12 s". */
fun progressText(
    progress: Strk20Progress,
    seconds: Long,
): String {
    val phase =
        when (progress.phase) {
            Strk20Phase.WAITING_FOR_POOL_MATURITY -> PrivacyCopy.phaseWaitingPoolMaturity
            Strk20Phase.BUILDING_PROOF_REQUEST -> PrivacyCopy.phaseBuildingProofRequest
            Strk20Phase.PROVING -> PrivacyCopy.phaseProving
            Strk20Phase.RELAYING_PRIVATELY -> PrivacyCopy.phaseRelayingPrivately
        }
    val elapsed =
        if (seconds < SECONDS_PER_MINUTE) {
            PrivacyCopy.progressSeconds.replace("{seconds}", "$seconds")
        } else {
            PrivacyCopy.progressMinutes
                .replace("{minutes}", "${seconds / SECONDS_PER_MINUTE}")
                .replace("{seconds}", "${seconds % SECONDS_PER_MINUTE}")
        }
    val template = if (progress.attempts > 1u) PrivacyCopy.progressLineAttempt else PrivacyCopy.progressLine
    return template
        .replace("{phase}", phase)
        .replace("{attempt}", "${progress.attempt}")
        .replace("{attempts}", "${progress.attempts}")
        .replace("{elapsed}", elapsed)
}

/** `preparationDetails`: head, what will happen, the public-registration panel, Cost, Technical details, Confirm. */
@Composable
private fun ActivationReviewCard(
    review: ActivationReview,
    confirm: () -> Unit,
) {
    val skin = LocalSkin.current
    var technicalOpen by remember { mutableStateOf(false) }
    val panel = RoundedCornerShape(BrambleRadius.lg)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg)) {
        ReviewHead()
        Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
            Eyebrow(PrivacyCopy.reviewWhatWillHappen)
            Text(
                if (review.poolFee == null) PrivacyCopy.reviewOutcome else PrivacyCopy.reviewOutcomeWithPoolFee,
                color = skin.text,
                style = textStyle(BrambleTypeScale.body),
            )
        }
        Text(
            PrivacyCopy.reviewRegistrationPublic,
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
            modifier = Modifier.fillMaxWidth().background(skin.panel, panel).padding(BrambleSpace.md),
        )
        Eyebrow(PrivacyCopy.reviewCost)
        Rows(
            listOfNotNull(
                PrivacyCopy.reviewMaxFee to (review.maxFee ?: PrivacyCopy.reviewUnavailable),
                review.poolFee?.let {
                    PrivacyCopy.reviewPoolFee to
                        PrivacyCopy.reviewPoolFeeValue.replace("{amount}", it)
                },
                PrivacyCopy.reviewSubmission to PrivacyCopy.reviewPublicAccountTransaction,
            ),
        )
        Disclosure(PrivacyCopy.reviewTechnical, technicalOpen, onToggle = { technicalOpen = !technicalOpen }) {
            Rows(
                listOfNotNull(
                    PrivacyCopy.reviewNetwork to review.network,
                    review.pool?.let {
                        PrivacyCopy.reviewPool to
                            shortAddress(it)
                    },
                ),
            )
            Text(review.summary, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        }
        PillButton(
            PrivacyCopy.reviewActivate,
            icon = BrambleIconName.SHIELD,
            enabled = review.canConfirm,
            onClick = confirm,
        )
    }
}

/** The decision head: the shield seal over "Reviewed intent · Activate private balances". */
@Composable
private fun ReviewHead() {
    val skin = LocalSkin.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        Medallion(BrambleIconName.SHIELD)
        Column {
            Eyebrow(PrivacyCopy.reviewReviewedIntent)
            Text(
                PrivacyCopy.reviewActivate,
                color = skin.text,
                style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
            )
        }
    }
}

/** `label · value` rows on a panel. */
@Composable
internal fun Rows(rows: List<Pair<String, String>>) {
    val skin = LocalSkin.current
    Column(
        Modifier.fillMaxWidth().background(skin.panel, RoundedCornerShape(BrambleRadius.lg)).padding(BrambleSpace.md),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
    ) {
        rows.forEach { (label, value) ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(label, color = skin.muted, style = textStyle(BrambleTypeScale.label))
                Text(
                    value,
                    color = skin.text,
                    style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
                    textAlign = TextAlign.End,
                )
            }
        }
    }
}
