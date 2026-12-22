package org.bramble.wallet

import org.bramble.core.CoreException
import org.bramble.core.redactEndpoints
import org.bramble.wallet.design.BrambleCopy
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.privacy.PrivacyCopy
import java.util.Locale

/**
 * User-facing text for a core error, in the iOS (and extension) wording. Never includes user
 * input: reviewed rejections use generated copy, and other `InvalidInput` reasons go
 * through [redact] (the core's
 * `redactEndpoints`), as every failure text does before it is shown, logged or reported: an RPC
 * override URL may carry an API key.
 */
fun describe(
    error: Throwable,
    redact: (String) -> String = ::redactEndpoints,
): String =
    when (error) {
        is CoreException.WrongPassword -> BrambleCopy.incorrectPassphrase
        is CoreException.Throttled -> throttledText(error.retryAfterMs.toLong())
        is CoreException.BiometricInvalidated -> securityCopy(BrambleCopy.biometricInvalidated)
        is CoreException.InvalidInput -> invalidInputError(error.reason, redact)
        is CoreException.MultisigRemovalUnconfirmed -> friendlyError(error.reason)
        is CoreException.Rpc -> reviewedError(error.reason) ?: GENERIC_STORE_ERROR
        is CoreException.Strk20PriorWriteUnresolved, is CoreException.Strk20PriorWriteInFlight -> PrivacyCopy.unlockBody
        is CoreException.WalletExists -> "A wallet already exists on this device"
        is CoreException.Locked -> "The wallet is locked"
        else -> GENERIC_STORE_ERROR
    }

private const val GENERIC_STORE_ERROR = "Something went wrong. Try again."

private fun invalidInputError(
    reason: String,
    redact: (String) -> String,
): String = reviewedError(reason) ?: redact(reason.replaceFirstChar { it.uppercase() })

/** The refusals the extension's reviewed copy words, read through it; null for any other. */
private fun reviewedError(reason: String): String? =
    when (reason) {
        "braavos ledger account not found",
        "braavos ledger account status unavailable",
        "Contact keys changed",
        -> friendlyError(reason)

        else -> null
    }

/** "Too many attempts. Try again in 1:59." for a remaining delay, rounded up to the second. */
fun throttledText(ms: Long): String {
    val seconds = (ms + MILLIS_PER_SECOND - 1) / MILLIS_PER_SECOND
    val time =
        if (seconds >= SECONDS_PER_HOUR) {
            String.format(
                Locale.ROOT,
                "%d:%02d:%02d",
                seconds / SECONDS_PER_HOUR,
                seconds % SECONDS_PER_HOUR / SECONDS_PER_MINUTE,
                seconds % SECONDS_PER_MINUTE,
            )
        } else {
            String.format(Locale.ROOT, "%d:%02d", seconds / SECONDS_PER_MINUTE, seconds % SECONDS_PER_MINUTE)
        }
    return BrambleCopy.throttled.replace("{time}", time)
}

private const val MILLIS_PER_SECOND = 1_000L
private const val SECONDS_PER_MINUTE = 60L
private const val SECONDS_PER_HOUR = 3_600L

/** The idle-lock copy counts whole minutes. */
private const val MILLIS_PER_MINUTE = 60_000L

/** Android's name for its biometric, at the start of a sentence and inside one. */
private const val BIOMETRY = "Fingerprint"

/**
 * Fills the generated vault-security copy: `{biometry}` ("Fingerprint" when it opens the
 * sentence, "fingerprint" inside one, as "Unlock with fingerprint") and `{minutes}` (the idle
 * lock, from the generated constant).
 */
fun securityCopy(template: String): String {
    val biometry = if (template.startsWith("{biometry}")) BIOMETRY else BIOMETRY.lowercase()
    return template
        .replace("{biometry}", biometry)
        .replace("{minutes}", (BrambleCopy.idleLockMs / MILLIS_PER_MINUTE).toString())
}
