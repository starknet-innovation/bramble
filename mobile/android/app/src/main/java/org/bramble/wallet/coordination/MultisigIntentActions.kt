package org.bramble.wallet.coordination

import kotlinx.coroutines.CancellationException
import org.bramble.core.AccountRecord
import org.bramble.core.CoreException
import org.bramble.core.MultisigDeviceSigningInterface
import org.bramble.core.MultisigDeviceStep
import org.bramble.core.MultisigIntent
import org.bramble.core.MultisigProposalRequest
import org.bramble.core.StepReply
import org.bramble.core.TokenPreferences
import org.bramble.wallet.WalletStore
import org.bramble.wallet.ledger.DeviceSigning
import org.bramble.wallet.ledger.LedgerSigner
import org.json.JSONObject
import org.json.JSONTokener

// The intent card's actions beyond sign and submit (#990), with `MultisigTransactions.kt`: update
// the network fee on a stale intent, delete one, add a pasted co-signer signature, and co-sign on
// a Ledger. The core checks and stores every result; this only moves bytes.

/**
 * "Update network fee" on the stale [stale] (`openUpdatedIntent`): the fee-updated version already
 * stored ([feeReplacement]), else its own stored calls proposed again at the current nonce and fee
 * (`Repropose`; the host names the intent, never its calls). The proposal's resend guard applies:
 * [confirmResend] is the person's "Send anyway".
 */
suspend fun CoordinationStore.updatedIntent(
    stale: MultisigIntent,
    tokens: TokenPreferences,
    confirmResend: Boolean = false,
): MultisigIntent {
    feeReplacement(stale)?.let { return it }
    val record =
        multisigs.value.firstOrNull { it.id == stale.multisigId }
            ?: throw CoreException.InvalidInput("That transaction is unavailable")
    return propose(MultisigProposalRequest.Repropose(stale.id), record, tokens, confirmResend)
}

/**
 * `feeReplacementIntentFor`: the open fee-updated version of the stale [stale] with the most
 * signatures, or null. The stale card reads it for its "Continue" label.
 */
suspend fun CoordinationStore.feeReplacement(stale: MultisigIntent): MultisigIntent? =
    work { core.multisigFeeReplacement(stale.id) }

/**
 * Deletes [intent] (`removeIntent`); the core keeps it out of later syncs and refuses while its
 * submission is under way.
 */
suspend fun CoordinationStore.remove(intent: MultisigIntent) {
    work { core.removeMultisigIntent(intent.id) }
    refresh()
}

/**
 * Adds a co-signer's pasted signature to the collecting [intent] (`importSignature`) against a
 * fresh read; the core verifies it over the frozen hash before it counts.
 */
suspend fun CoordinationStore.importSignature(
    fragment: SignatureFragment,
    intent: MultisigIntent,
): MultisigIntent {
    val read = intentRead(intent.id)
    val imported = work { core.importMultisigSignature(intent.id, fragment.publicKey, fragment.r, fragment.s, read) }
    refresh()
    return imported
}

/**
 * Co-signs [intent] on the Ledger that holds [account] (`signMultisigIntentOnDevice`) through the
 * "Confirm on your Ledger" sheet. Returns the stored intent, or null when the person cancelled on
 * the sheet (nothing was signed). The core builds every APDU and verifies the device's signature
 * before storing it; this relays bytes unread.
 */
suspend fun CoordinationStore.signOnDevice(
    intent: MultisigIntent,
    account: AccountRecord,
    device: DeviceSigning? = null,
): MultisigIntent? {
    // The sheet first: a session opened without one would hold the signer's claim until collected.
    val ledger = device ?: checkNotNull(LedgerSigner.shared) { "no Ledger signer" }
    val read = intentRead(intent.id)
    val signing = work { core.signMultisigIntentOnDevice(intent.id, account.id, read) }
    val signed =
        try {
            runDeviceSigning(signing, ledger, account)
        } finally {
            ledger.finish()
            signing.destroy()
        }
    refresh()
    return if (signed) storedIntents(intent.multisigId).firstOrNull { it.id == intent.id } else null
}

/**
 * Relays one Ledger co-signature through the device sheet: each APDU out unread and its answer
 * back, a refusal parked until the person tries again or cancels. True once the core stored the
 * signature; false when the person cancelled. Throws the core's refusal.
 */
internal suspend fun runDeviceSigning(
    signing: MultisigDeviceSigningInterface,
    device: DeviceSigning,
    account: AccountRecord,
): Boolean {
    var step: MultisigDeviceStep? = work { signing.start() }
    while (step != null && step !is MultisigDeviceStep.Signed) {
        step = next(step, signing, device, account)
    }
    return step != null
}

/** The step after [step], or null when the person cancelled on the sheet. */
private suspend fun next(
    step: MultisigDeviceStep,
    signing: MultisigDeviceSigningInterface,
    device: DeviceSigning,
    account: AccountRecord,
): MultisigDeviceStep? =
    when (step) {
        is MultisigDeviceStep.Device -> {
            when (val reply = device.exchange(step.apdu, account)) {
                is StepReply.Device -> work { signing.reply(reply.reply) }
                is StepReply.DeviceFailure -> work { signing.transportFailure(reply.failure) }
                else -> null
            }
        }

        is MultisigDeviceStep.DeviceRetry -> {
            if (device.refused(step.reason, account)) work { signing.retry() } else null
        }

        is MultisigDeviceStep.Signed -> {
            step
        }
    }

/**
 * A co-signer's pasted signature (`parseArgentMultisigSignature`): a JSON object with exactly
 * `publicKey`, `r` and `s`, each a string. The core checks each is a canonical non-zero felt and
 * verifies the signature; anything else is refused here as "That signature isn't valid".
 *
 * @property publicKey the signer's public key.
 * @property r the signature's r.
 * @property s the signature's s.
 */
data class SignatureFragment(
    val publicKey: String,
    val r: String,
    val s: String,
) {
    /** Parses pasted text into a fragment. */
    companion object {
        private val FIELDS = listOf("publicKey", "r", "s")

        /** The fragment [text] holds, or null. */
        fun parse(text: String): SignatureFragment? {
            // One object and nothing after it, as `JSON.parse` and iOS read it.
            val tokener = JSONTokener(text.trim())
            val json = runCatching { tokener.nextValue() as? JSONObject }.getOrNull()?.takeUnless { tokener.more() }
            val values =
                json
                    ?.takeIf { it.keys().asSequence().toSet() == FIELDS.toSet() }
                    ?.let { obj -> FIELDS.mapNotNull { obj.opt(it) as? String } }
            return values?.takeIf { it.size == FIELDS.size }?.let { SignatureFragment(it[0], it[1], it[2]) }
        }
    }
}

/**
 * The class hash [intent] was frozen against (`configSnapshot.classHash` in its package, which the
 * core writes); null when the package does not carry one.
 */
fun snapshotClassHash(intent: MultisigIntent): String? =
    runCatching {
        JSONObject(intent.`package`).getJSONObject("intent").getJSONObject("configSnapshot").getString("classHash")
    }.getOrNull()

/** The stored fee-updated version of the stale [intent], or null when there is none or the core refuses. */
internal suspend fun storedReplacement(
    store: WalletStore,
    intent: MultisigIntent,
): MultisigIntent? =
    try {
        store.coordination.feeReplacement(intent)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (ignored: Exception) {
        null
    }

/**
 * Co-signs [intent] with [account]: a Ledger record on its device, through the sheet every Ledger
 * signature uses (null when the person cancelled there); any other record inside the core.
 */
internal suspend fun CoordinationStore.signWith(
    intent: MultisigIntent,
    account: AccountRecord,
): MultisigIntent? = if (account.ledger) signOnDevice(intent, account) else sign(intent, account.id)
