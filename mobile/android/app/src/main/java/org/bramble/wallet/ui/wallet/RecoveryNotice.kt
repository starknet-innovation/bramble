package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import org.bramble.core.ReadOnlyReason
import org.bramble.core.RecoveryReview
import org.bramble.core.RecoveryStage
import org.bramble.core.RecoveryState
import org.bramble.core.RecoveryStep
import org.bramble.core.ReplacedEscape
import org.bramble.core.Signability
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.makeRecoveryModel
import org.bramble.wallet.refreshSendState
import org.bramble.wallet.send.RecoveryFlowModel
import org.bramble.wallet.send.droppedRecovery
import org.bramble.wallet.staking.fill
import org.bramble.wallet.ui.collectAccounts
import java.math.BigInteger
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

// `readOnlyNotice` and `recoveryConfirmCopy` (`recovery-view.ts`), twin of the iOS
// `RecoveryNotice.swift`: the read-only flag under Home's total, advisory as the extension's (the
// send plan enforces). A phrase-recoverable account (Braavos 2FA, Ready guardian) adds where its
// removal stands and the one action it allows; a Ledger account is told recovery is unavailable.
// Every instant is one the chain reported; nothing here reads a clock.

/**
 * The flag's content.
 *
 * @property icon the rocket for "Not deployed", else the eye.
 * @property title "Not deployed" or "Read only".
 * @property detail the line under the title: where a removal stands, or why none is offered.
 * @property action "Recover account" or "Complete recovery"; null when nothing can be done here.
 */
data class RecoveryNoticeContent(
    val icon: BrambleIconName,
    val title: String,
    val detail: String?,
    val action: String?,
)

/** The flag for [verdict], or null when the account signs (or the verdict is unknown). */
fun recoveryNotice(
    verdict: Signability?,
    ledger: Boolean,
): RecoveryNoticeContent? =
    when {
        verdict == null || !verdict.readOnly -> {
            null
        }

        // Not read only for long: it signs once deployed, which is its own reviewed step.
        verdict.reason == ReadOnlyReason.UNDEPLOYED -> {
            RecoveryNoticeContent(
                BrambleIconName.ROCKET,
                RecoveryCopy.notDeployed,
                RecoveryCopy.undeployedBraavos,
                null,
            )
        }

        else -> {
            val (detail, action) = recoveryBody(verdict, ledger)
            RecoveryNoticeContent(BrambleIconName.EYE, RecoveryCopy.readOnly, detail, action)
        }
    }

/** The flag's line and action, in `readOnlyNotice`'s branch order. */
private fun recoveryBody(
    verdict: Signability,
    ledger: Boolean,
): Pair<String?, String?> {
    val argent = verdict.reason == ReadOnlyReason.GUARDIAN
    val recoverable = argent || verdict.reason == ReadOnlyReason.STRONG_SIGNER
    val pendingUntil = verdict.recovery?.pendingUntil
    return when {
        recoverable && ledger -> {
            (if (argent) RecoveryCopy.ledgerGuardian else RecoveryCopy.ledgerTwoFactor) to null
        }

        argent -> {
            guardianBody(verdict.recovery)
        }

        pendingUntil != null -> {
            atInstant(RecoveryCopy.braavosPending, pendingUntil) to null
        }

        recoverable && verdict.recovery?.stage == null -> {
            null to RecoveryCopy.recover
        }

        else -> {
            null to null
        }
    }
}

/** A Ready guardian's line and action by its removal's stage. */
private fun guardianBody(state: RecoveryState?): Pair<String?, String?> {
    val stage = state?.stage
    val expiresAt = state?.expiresAt
    val pendingUntil = state?.pendingUntil
    return when {
        stage == RecoveryStage.BACKUP_GUARDIAN -> {
            RecoveryCopy.backupPresent to null
        }

        stage == RecoveryStage.BACKUP_UNKNOWN -> {
            RecoveryCopy.backupUnknown to null
        }

        stage == RecoveryStage.READY && expiresAt != null -> {
            atInstant(RecoveryCopy.readyToComplete, expiresAt) to RecoveryCopy.completeRecovery
        }

        stage == RecoveryStage.EXPIRED && expiresAt != null -> {
            atInstant(RecoveryCopy.expired, expiresAt) to RecoveryCopy.recover
        }

        stage == RecoveryStage.OWNER_ESCAPE -> {
            RecoveryCopy.ownerEscape to RecoveryCopy.recover
        }

        stage == RecoveryStage.GUARDIAN_CHANGE -> {
            RecoveryCopy.guardianChange to RecoveryCopy.recover
        }

        pendingUntil != null && expiresAt != null -> {
            fill(
                RecoveryCopy.guardianPending,
                "from" to recoveryInstant(pendingUntil),
                "until" to recoveryInstant(expiresAt),
            ) to null
        }

        stage == null -> {
            null to RecoveryCopy.recover
        }

        else -> {
            null to null
        }
    }
}

/**
 * The step the flag's action starts, from the latest verdict only: a ready guardian escape
 * completes, any other guardian state starts one, and a 2FA signer is removed. Null when the flag
 * offers no action (never for a Ledger account).
 */
fun recoveryStep(
    verdict: Signability?,
    ledger: Boolean,
): RecoveryStep? {
    if (recoveryNotice(verdict, ledger)?.action == null || verdict == null) return null
    return when (verdict.reason) {
        ReadOnlyReason.GUARDIAN -> {
            if (verdict.recovery?.stage ==
                RecoveryStage.READY
            ) {
                RecoveryStep.GUARDIAN_COMPLETE
            } else {
                RecoveryStep.GUARDIAN_START
            }
        }

        ReadOnlyReason.STRONG_SIGNER -> {
            RecoveryStep.TWO_FACTOR
        }

        else -> {
            null
        }
    }
}

/**
 * `recoveryConfirmCopy`'s sentences for one step. Consent copy: it states what the account
 * contract will do, when, who can still cancel, and the most the submission may spend.
 *
 * @property title the confirmation's question.
 * @property warning `review.recovery.replaces`, announced, when starting cancels a pending change.
 * @property lines the consequence, timing, who can cancel, and the maximum fee, in order.
 * @property confirm the danger button's label (the user's verb).
 */
data class RecoveryConfirmCopy(
    val title: String,
    val warning: String?,
    val lines: List<String>,
    val confirm: String,
)

/** The confirmation for [review]. */
fun recoveryConfirmCopy(review: RecoveryReview): RecoveryConfirmCopy {
    val fee = fill(RecoveryCopy.maxFee, "fee" to strkFromFriTruncated(review.maxFee))
    val readyAt = recoveryInstant(review.readyAt)
    return when (review.step) {
        RecoveryStep.TWO_FACTOR -> {
            RecoveryConfirmCopy(
                RecoveryCopy.braavosTitle,
                null,
                listOf(RecoveryCopy.braavosConsequence, fill(RecoveryCopy.braavosTiming, "at" to readyAt), fee),
                RecoveryCopy.braavosConfirm,
            )
        }

        RecoveryStep.GUARDIAN_COMPLETE -> {
            RecoveryConfirmCopy(
                RecoveryCopy.completeTitle,
                null,
                listOf(RecoveryCopy.completeConsequence, fee),
                RecoveryCopy.completeConfirm,
            )
        }

        RecoveryStep.GUARDIAN_START -> {
            val until = review.expiresAt
            val timing =
                if (until == null) {
                    fill(RecoveryCopy.startTiming, "at" to readyAt)
                } else {
                    fill(RecoveryCopy.startTimingWindow, "from" to readyAt, "until" to recoveryInstant(until))
                }
            val change =
                review.replaces?.let {
                    if (it == ReplacedEscape.OWNER_ESCAPE) RecoveryCopy.ownerEscape else RecoveryCopy.guardianChange
                }
            RecoveryConfirmCopy(
                RecoveryCopy.startTitle,
                change?.let { fill(RecoveryCopy.replaces, "change" to it) },
                listOf(RecoveryCopy.startConsequence, timing, RecoveryCopy.readyCancel, fee),
                RecoveryCopy.startConfirm,
            )
        }
    }
}

/** FRI per STRK. */
private val FRI_PER_STRK = BigInteger.TEN.pow(18)

/** `formatFri` keeps at most six fraction digits. */
private const val FRI_FRACTION_DIGITS = 6

/**
 * `formatFri` (`sidepanel/shared/parts.ts`), line for line: base-10 FRI as STRK, the fraction
 * truncated to six digits with trailing zeros dropped; the raw text when it is not an integer.
 * Plain Kotlin rather than the core's `formatTokenAmount`, so the JVM tests can run it.
 */
fun strkFromFriTruncated(fri: String): String {
    val raw = fri.toBigIntegerOrNull() ?: return fri
    val whole = raw / FRI_PER_STRK
    val fraction =
        (raw % FRI_PER_STRK + FRI_PER_STRK)
            .toString()
            .drop(1)
            .take(FRI_FRACTION_DIGITS)
            .trimEnd('0')
    return if (fraction.isEmpty()) "$whole STRK" else "$whole.$fraction STRK"
}

private val LAST_FORMATTABLE_SECOND = LocalDateTime.MAX.toEpochSecond(ZoneOffset.UTC).toULong()

private val recoveryDay = DateTimeFormatter.ofPattern("dd/MM/yy", Locale.ROOT).withZone(ZoneOffset.UTC)
private val recoveryClock = DateTimeFormatter.ofPattern("HH'h'mm", Locale.ROOT).withZone(ZoneOffset.UTC)

/**
 * `formatUtcInstant`: a unix-seconds instant as "DD/MM/YY at HHhMM UTC", minutes floored. The
 * instant comes from the chain through a user-chosen endpoint, so one past the last formattable
 * second ([LocalDateTime.MAX], year 999,999,999) is clamped to it rather than thrown out of the
 * composition.
 */
fun recoveryInstant(epochSeconds: ULong): String {
    val instant = Instant.ofEpochSecond(minOf(epochSeconds, LAST_FORMATTABLE_SECOND).toLong())
    return fill(RecoveryCopy.instant, "date" to recoveryDay.format(instant), "time" to recoveryClock.format(instant))
}

private fun atInstant(
    template: String,
    epochSeconds: ULong,
): String = fill(template, "at" to recoveryInstant(epochSeconds))

/**
 * The flag on Home, and its confirmation in place of the flag's body while armed (Cancel and a
 * danger confirm). The action lives in [RecoveryNoticeViewModel] and runs on the store's app
 * scope, so a submission outlives Home; an armed one is dropped on any change of account, network
 * or verdict, and when Home goes away.
 */
@Composable
internal fun RecoveryNoticeCard(store: WalletStore) {
    val held = viewModel { RecoveryNoticeViewModel(store) }
    // Held above the early return, so a verdict that hides the card still drops (and closes) it.
    val signability by store.signability.collectAsState()
    val active = store.collectAccounts().active
    val network by store.network.collectAsState()
    LaunchedEffect(signability, active?.id, network) {
        held.model = droppedRecovery(held.model)
    }
    // Leaving Home drops an armed confirmation, as the side panel's re-render does.
    DisposableEffect(Unit) { onDispose { held.model = droppedRecovery(held.model) } }
    val content = recoveryNotice(signability, active?.ledger == true) ?: return
    val model = held.model
    val skin = LocalSkin.current
    Column(
        Modifier
            .fillMaxWidth()
            .background(skin.panel, RoundedCornerShape(BrambleRadius.lg))
            .padding(BrambleSpace.md),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
    ) {
        val armed = model?.stage as? RecoveryFlowModel.Stage.Armed
        if (armed != null) {
            Confirmation(recoveryConfirmCopy(armed.review), model) {
                store.appScope.launch {
                    model.confirm()?.let { outcome ->
                        store.showToast(outcome.message, positive = outcome.succeeded)
                        // Whatever happened, the confirmation is spent; re-read the chain's recovery state.
                        store.refreshSendState()
                    }
                }
            }
        } else {
            Row(
                horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BrambleIcon(content.icon, skin.muted)
                Text(
                    content.title,
                    color = skin.text,
                    style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
                )
            }
            content.detail?.let { Text(it, color = skin.muted, style = textStyle(BrambleTypeScale.caption)) }
            content.action?.let { label ->
                val busy =
                    model?.stage == RecoveryFlowModel.Stage.Reviewing ||
                        model?.stage == RecoveryFlowModel.Stage.Submitting
                PillButton(label, kind = PillKind.SECONDARY, busy = busy, enabled = !busy) {
                    model?.cancel()
                    val next = store.makeRecoveryModel()
                    held.model = next
                    next?.let { store.appScope.launch { it.review()?.let { text -> store.showToast(text) } } }
                }
            }
        }
    }
}

@Composable
private fun Confirmation(
    copy: RecoveryConfirmCopy,
    model: RecoveryFlowModel,
    confirm: () -> Unit,
) {
    val skin = LocalSkin.current
    Text(
        copy.title,
        color = skin.text,
        style = textStyle(BrambleTypeScale.body, BrambleWeight.bold),
        modifier = Modifier.semantics { heading() },
    )
    copy.warning?.let {
        Text(
            it,
            color = skin.danger,
            style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive },
        )
    }
    copy.lines.forEach { Text(it, color = skin.muted, style = textStyle(BrambleTypeScale.caption)) }
    val submitting = model.stage == RecoveryFlowModel.Stage.Submitting
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
        PillButton(RecoveryCopy.cancel, Modifier.weight(1f), kind = PillKind.SECONDARY, enabled = !submitting) {
            model.cancel()
        }
        PillButton(
            copy.confirm,
            Modifier.weight(1f),
            kind = PillKind.DANGER,
            busy = submitting,
            enabled = !submitting,
        ) {
            confirm()
        }
    }
}
