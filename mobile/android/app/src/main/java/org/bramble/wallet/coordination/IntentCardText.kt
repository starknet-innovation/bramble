package org.bramble.wallet.coordination

import org.bramble.core.ArgentMultisigConfig
import org.bramble.core.ConfigChange
import org.bramble.core.IntentState
import org.bramble.core.MultisigIntent
import org.bramble.core.StaleReason

/**
 * The intent card's #990 sentences, with [MultisigTxText]: a stale intent's note and fee-update
 * control, a fee-updated version's note, and the decoded signer change (`configReviewView`). Every
 * template is the extension's ([MultisigCopy]), filled as its `t()` fills it.
 */
internal object IntentCardText {
    private const val SHORT_LINE = 24
    private const val SHORT_HEAD = 14
    private const val SHORT_TAIL = 6

    /** The extension's `t()` placeholders: each `{name}` becomes its value. */
    fun fill(
        template: String,
        vararg values: Pair<String, String>,
    ): String = values.fold(template) { text, (key, value) -> text.replace("{$key}", value) }

    /**
     * A stale card's note (`intentAction`). Only a fee refusal at an unmoved nonce reads as refused;
     * anything else may have been sent by a co-signer (audit M3). No sentence says nothing was sent.
     */
    fun staleNote(
        intent: MultisigIntent,
        hasReplacement: Boolean,
    ): String {
        val lead =
            when (intent.staleReason) {
                StaleReason.FEE -> MultisigCopy.staleFeeRefused
                StaleReason.PROOF -> MultisigCopy.staleProofExpired
                else -> MultisigCopy.staleMayHaveBeenSent
            }
        if (!MultisigTxText.full(intent)) return fill(MultisigCopy.noteOutOfDate, "lead" to lead)
        return fill(
            if (hasReplacement) MultisigCopy.noteContinueFeeUpdated else MultisigCopy.noteUpdateFee,
            "lead" to lead,
            "fresh" to approvals(true, intent.threshold),
            "approvals" to approvals(false, intent.threshold),
        )
    }

    /** A fee-updated version's note: its approvals start again. */
    fun replacementNote(intent: MultisigIntent): String =
        fill(
            MultisigCopy.noteReplacement,
            "fresh" to approvals(true, intent.threshold),
            "signed" to intent.signedPublicKeys.size.toString(),
        )

    /** The stale card's fee-update control (`data-ms-refresh-intent`'s label). */
    fun updateFeeLabel(
        intent: MultisigIntent,
        hasReplacement: Boolean,
    ): String =
        when {
            hasReplacement -> MultisigCopy.actionContinueFeeUpdated
            MultisigTxText.full(intent) -> MultisigCopy.actionUpdateFee
            else -> MultisigCopy.actionCreateCurrent
        }

    /** Whether a stale card offers "Try unchanged fee again": only when fully signed. */
    fun offersRetry(intent: MultisigIntent): Boolean = intent.state == IntentState.STALE && MultisigTxText.full(intent)

    /** `configReviewView`'s threshold line: before (the intent's snapshot) and after. */
    fun changeThreshold(
        intent: MultisigIntent,
        current: Int,
        next: ArgentMultisigConfig,
    ): String =
        fill(
            MultisigCopy.changeThreshold,
            "before" to intent.threshold.toString(),
            "beforeTotal" to current.toString(),
            "after" to next.threshold.toString(),
            "afterTotal" to next.signerPublicKeys.size.toString(),
        )

    /** "Resulting threshold · t of n". */
    fun resultingThreshold(next: ArgentMultisigConfig): String =
        fill(
            MultisigCopy.changeResultingThreshold,
            "threshold" to next.threshold.toString(),
            "total" to next.signerPublicKeys.size.toString(),
        )

    /**
     * `configReviewView`'s exact change: one "Add <key>" or "Remove <key>" line per key (a
     * replacement removes, then adds), shortened as the extension shortens it, with the key to copy
     * whole. A threshold change has none.
     */
    fun changeLines(change: ConfigChange): List<ChangeLine> {
        val add = { key: String ->
            ChangeLine(shortLine(fill(MultisigCopy.changeAdd, "key" to key)), key, MultisigCopy.changeCopyAdd)
        }
        val remove = { key: String ->
            ChangeLine(shortLine(fill(MultisigCopy.changeRemove, "key" to key)), key, MultisigCopy.changeCopyRemove)
        }
        return when (change) {
            is ConfigChange.AddSigners -> {
                change.signerPublicKeys.map(add)
            }

            is ConfigChange.RemoveSigners -> {
                change.signerPublicKeys.map(remove)
            }

            is ConfigChange.ChangeThreshold -> {
                emptyList()
            }

            is ConfigChange.ReplaceSigner -> {
                listOf(
                    remove(change.removeSignerPublicKey),
                    add(change.addSignerPublicKey),
                )
            }
        }
    }

    /** "{count} approval(s)", or "{count} fresh approval(s)" when [fresh]. */
    private fun approvals(
        fresh: Boolean,
        count: UInt,
    ): String {
        val one = if (fresh) MultisigCopy.freshApprovalsOne else MultisigCopy.approvalsOne
        val many = if (fresh) MultisigCopy.freshApprovalsMany else MultisigCopy.approvalsMany
        return fill(if (count == 1u) one else many, "count" to count.toString())
    }

    /** `changedSignerLine`: whole up to 24 characters, else its first 14 and last 6. */
    private fun shortLine(line: String): String =
        if (line.length > SHORT_LINE) "${line.take(SHORT_HEAD)}…${line.takeLast(SHORT_TAIL)}" else line
}

/**
 * One line of a signer change: what it reads, the key it copies, and its copy control's label.
 *
 * @property text the line as shown.
 * @property key the signer key, copied whole.
 * @property copyLabel the copy control's label.
 */
internal data class ChangeLine(
    val text: String,
    val key: String,
    val copyLabel: String,
)
