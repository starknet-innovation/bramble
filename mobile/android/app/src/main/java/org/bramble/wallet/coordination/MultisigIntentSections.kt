package org.bramble.wallet.coordination

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import org.bramble.core.ArgentMultisigConfig
import org.bramble.core.ConfigChange
import org.bramble.core.MultisigIntent
import org.bramble.core.MultisigTxFailure
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Disclosure
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.ui.CopyButton
import org.bramble.wallet.ui.shortAddress

// The intent card's sections beyond its action (#990), twin of the iOS
// `SignerChangeSection.swift`: the decoded signer change and the pasted co-signer signature.

/**
 * `configReviewView`: the signer change an intent's one call makes, decoded by the core against the
 * multisig's stored configuration ([MultisigIntent.change]): threshold before and after, the
 * [current] signers, the exact additions and removals, and the resulting signers. Every key copies
 * whole, so a co-signer can check the key they were told against the one being signed.
 */
@Composable
internal fun SignerChangeSection(
    store: WalletStore,
    intent: MultisigIntent,
    change: ConfigChange,
    next: ArgentMultisigConfig,
    current: List<String>,
) {
    Eyebrow(MultisigCopy.changeLabel)
    Line(IntentCardText.changeThreshold(intent, current.size, next))
    Line(MultisigCopy.changeCurrent)
    Keys(store, current)
    Line(MultisigCopy.changeExact)
    IntentCardText.changeLines(change).forEach { line ->
        Row(Modifier.fillMaxWidth()) {
            Text(
                line.text,
                Modifier.weight(1f),
                color = LocalSkin.current.text,
                style = textStyle(BrambleTypeScale.caption),
            )
            CopyButton(store, line.key, line.copyLabel)
        }
    }
    Line(IntentCardText.resultingThreshold(next))
    Line(MultisigCopy.changeResultingSigners)
    Keys(store, next.signerPublicKeys)
}

@Composable
private fun Line(text: String) =
    Text(text, color = LocalSkin.current.text, style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold))

/** Numbered signer keys, each shortened and copied whole. */
@Composable
private fun Keys(
    store: WalletStore,
    keys: List<String>,
) {
    keys.forEachIndexed { index, key ->
        Row(Modifier.fillMaxWidth()) {
            Caption("${index + 1}  ${shortAddress(key)}")
            CopyButton(store, key, MultisigCopy.changeCopyKey)
        }
    }
}

/**
 * "Add a co-signer signature" (`collaborationTools`' signature form): paste one signature fragment a
 * signer returned; the core verifies it before it counts toward the threshold.
 */
@Composable
internal fun SignaturePasteSection(
    busy: Boolean,
    add: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    var text by remember { mutableStateOf("") }
    Disclosure(MultisigCopy.collabAddTitle, open, { open = !open }) {
        BrambleField(
            MultisigCopy.collabFragment,
            """{"publicKey":"0x…","r":"0x…","s":"0x…"}""",
            text,
            { text = it },
            kind = SecretKind.ADDRESS,
            hint = MultisigCopy.collabAddHint,
            modifier = Modifier.testTag("multisig-signature-fragment"),
        )
        PillButton(MultisigCopy.collabVerifyAdd, kind = PillKind.SECONDARY, busy = busy, enabled = text.isNotBlank()) {
            add(text)
        }
    }
}

/**
 * "Delete saved transaction" (`intentDeleteButton`): the first press asks again ("Confirm delete",
 * with "Tap again to delete" for screen readers, as the iOS accessibility hint); the second deletes.
 */
@Composable
internal fun DeleteIntentButton(
    confirming: Boolean,
    busy: Boolean,
    press: () -> Unit,
) {
    PillButton(
        if (confirming) MultisigCopy.intentsConfirmDelete else MultisigCopy.intentsDelete,
        Modifier.semantics { if (confirming) stateDescription = MultisigCopy.intentsTapAgain },
        kind = PillKind.DANGER,
        busy = busy,
        onClick = press,
    )
}

/**
 * The card's callbacks: [changed] hands the card's host the intent as stored after an action, and
 * [run] runs one action busy, reporting its result line or the core's refusal.
 */
internal data class CardCalls(
    val changed: (MultisigIntent) -> Unit,
    val run: (suspend () -> String?) -> Unit,
)

/**
 * "Share securely with co-signers": shown only while collecting against a fresh read of the
 * signers, as the extension's card.
 */
@Composable
internal fun ShareSecurely(
    store: WalletStore,
    intent: MultisigIntent,
    busy: Boolean,
    calls: CardCalls,
) {
    PillButton(
        MultisigCopy.actionShareSecurely,
        kind = PillKind.SECONDARY,
        icon = BrambleIconName.SEND,
        busy = busy,
    ) { calls.run { store.coordination.share(intent) } }
}

/**
 * "Update network fee" (or "Continue" to a stored fee-updated version) on a stale intent, and
 * "Try unchanged fee again" when the extension offers it. A RESEND_UNCONFIRMED refusal arms the
 * button as "Send anyway"; the next press confirms the resend.
 */
@Composable
internal fun UpdateFeeButtons(
    store: WalletStore,
    intent: MultisigIntent,
    busy: Boolean,
    hasReplacement: Boolean,
    calls: CardCalls,
) {
    var resendArmed by remember { mutableStateOf(false) }
    val label =
        if (resendArmed) {
            MultisigCopy.actionSendAnyway
        } else {
            IntentCardText.updateFeeLabel(
                intent,
                hasReplacement,
            )
        }
    PillButton(label, busy = busy) {
        val confirm = resendArmed
        calls.run {
            try {
                calls.changed(store.coordination.updatedIntent(intent, store.portfolio.preferences, confirm))
                resendArmed = false
                updatedNotice(intent)
            } catch (error: MultisigTxException) {
                resendArmed = error.failure == MultisigTxFailure.RESEND_UNCONFIRMED
                throw error
            }
        }
    }
    if (IntentCardText.offersRetry(intent)) {
        PillButton(MultisigCopy.actionTryUnchangedFee, kind = PillKind.SECONDARY, busy = busy) {
            calls.run { MultisigTxText.submitted(store.coordination.submit(intent)) }
        }
    }
}

/** The paste section wired to the core: an unparseable fragment calls [invalid] without a read. */
@Composable
internal fun PasteSignature(
    store: WalletStore,
    intent: MultisigIntent,
    busy: Boolean,
    calls: CardCalls,
    invalid: () -> Unit,
) {
    SignaturePasteSection(busy) { text ->
        val fragment = SignatureFragment.parse(text)
        if (fragment == null) {
            invalid()
        } else {
            calls.run {
                calls.changed(store.coordination.importSignature(fragment, intent))
                MultisigCopy.intentsSignatureImported
            }
        }
    }
}

/** Hands [changed] the intent as stored now, so a refusal that marked it stale shows. */
internal suspend fun rereadIntent(
    store: WalletStore,
    intent: MultisigIntent,
    changed: (MultisigIntent) -> Unit,
) {
    store.coordination
        .intents(intent.multisigId)
        .firstOrNull { it.id == intent.id }
        ?.let(changed)
}
