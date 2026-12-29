package org.bramble.wallet.send

import org.bramble.core.SendFailure
import org.bramble.core.SendFailureCode
import org.bramble.core.gatewayRefusalMessage
import org.bramble.core.networkRejectionMessage
import org.bramble.core.recoveryRefusalMessage
import org.bramble.wallet.errors.friendlyError

// The Send journey's text helpers, split from SendFlowModel.kt: the failure wording and the Half
// shortcut's integer halving. Pure functions over core values; no state.

/** The extension's wording per failure code (`SendCopy`, generated). */
object SendFailureText {
    /** The core's code for a device signature that did not verify on the account's key. */
    private const val VERIFY_FAILED = "signature-verify-failed"

    private val reasons: Map<SendFailureCode, String> =
        mapOf(
            SendFailureCode.REVIEWED_FEE_EXCEEDED to SendCopy.reviewedFeeExceeded,
            SendFailureCode.REVIEWED_FEE_REQUIRED to SendCopy.reviewedFeeRequired,
            SendFailureCode.REVIEWED_DEPLOYMENT_FEE_EXCEEDED to SendCopy.reviewedDeploymentFeeExceeded,
            SendFailureCode.REVIEWED_DEPLOYMENT_FEE_REQUIRED to SendCopy.reviewedDeploymentFeeRequired,
            SendFailureCode.POISONED_RECIPIENT to SendCopy.poisonedRecipient,
            SendFailureCode.WRONG_CHAIN to SendCopy.failureWrongChain,
            SendFailureCode.PREPARATION_UNAVAILABLE to SendCopy.failurePreparationUnavailable,
            SendFailureCode.HASH_MISMATCH to SendCopy.failureHashMismatch,
            SendFailureCode.SUBMISSION_INDETERMINATE to SendCopy.failureIndeterminate,
            SendFailureCode.DEPLOYMENT_STATUS_UNKNOWN to SendCopy.failureDeploymentStatusUnknown,
            SendFailureCode.DEPLOYMENT_UNCONFIRMED to SendCopy.failureDeploymentUnconfirmed,
            SendFailureCode.DEPLOYMENT_THEN_INVOKE_UNCONFIRMED to SendCopy.failureDeploymentThenInvokeUnconfirmed,
            SendFailureCode.AUTO_DEPLOYMENT_FAILED to SendCopy.failureAutoDeploymentFailed,
            SendFailureCode.ALREADY_DEPLOYED to SendCopy.failureAlreadyDeployed,
            SendFailureCode.UNRECOGNISED_FEE_UNIT to SendCopy.failureUnrecognisedUnit,
            SendFailureCode.ACCOUNT_CLASS_UNRECOGNISED to SendCopy.failureAccountClassUnrecognised,
            SendFailureCode.ACCOUNT_CLASS_UNSUPPORTED to SendCopy.failureAccountClassUnsupported,
            SendFailureCode.ACCOUNT_NOT_DEPLOYABLE to SendCopy.failureAccountNotDeployable,
            SendFailureCode.ACCOUNT_OWNER_MISMATCH to SendCopy.failureAccountOwnerMismatch,
            SendFailureCode.ACCOUNT_OWNER_TYPE_UNSUPPORTED to SendCopy.failureAccountOwnerTypeUnsupported,
            SendFailureCode.ACCOUNT_GUARDIAN_UNSUPPORTED to SendCopy.failureAccountGuardianUnsupported,
            SendFailureCode.BRAAVOS_DEPLOY_FIRST to SendCopy.failureBraavosDeployFirst,
            SendFailureCode.BRAAVOS_NOT_DEPLOYABLE to SendCopy.failureBraavosNotDeployable,
            SendFailureCode.BRAAVOS_CLASS_UNRECOGNISED to SendCopy.failureBraavosClassUnrecognised,
            SendFailureCode.BRAAVOS_OWNER_MISMATCH to SendCopy.failureBraavosOwnerMismatch,
            SendFailureCode.BRAAVOS_SIGNER_LIST_MALFORMED to SendCopy.failureBraavosSignerListMalformed,
            SendFailureCode.BRAAVOS_STRONG_SIGNER to SendCopy.failureBraavosStrongSigner,
            SendFailureCode.DEPLOYMENT_IN_PROGRESS to SendCopy.failureDeploymentInProgress,
            SendFailureCode.MULTISIG_AUTHORITY_CHANGED to SendCopy.failureMultisigAuthorityChanged,
        )

    /**
     * The failure line for [failure], with its hash and (for a Ready refusal) the account class
     * filled in; a node's own refusal (`NODE_ERROR` with a `detail`, audit A12) as the core's
     * "The network rejected this transaction: …", never logged; the generic line for other codes.
     */
    fun message(failure: SendFailure): String {
        val reason = reasons[failure.code]
        val nodeReason = failure.detail?.takeIf { failure.code == SendFailureCode.NODE_ERROR }
        return when {
            // A Ledger signature that did not verify reads as the Ledger catalogue's sentence.
            failure.code == SendFailureCode.DEVICE_REFUSED -> {
                friendlyError(failure.detail ?: VERIFY_FAILED)
            }

            // The core words these from the failure's closed `detail` code; anything else is the default.
            failure.code == SendFailureCode.GATEWAY_REFUSED -> {
                gatewayRefusalMessage(failure.detail.orEmpty())?.let { SendCopy.failurePrefix + it }
                    ?: SendCopy.failureDefault
            }

            failure.code == SendFailureCode.RECOVERY_REFUSED -> {
                recoveryRefusalMessage(failure.detail.orEmpty())?.let { SendCopy.failurePrefix + it }
                    ?: SendCopy.failureDefault
            }

            nodeReason != null -> {
                SendCopy.failurePrefix + networkRejectionMessage(nodeReason)
            }

            reason == null -> {
                SendCopy.failureDefault
            }

            else -> {
                worded(failure, reason)
            }
        }
    }

    /**
     * [reason] with its blanks filled. A write that may be on chain is never called "not sent"
     * ([mayHaveReachedChain]): its sentence stands alone, as the extension's `outcomeUnknownReason`
     * leaves it.
     */
    private fun worded(
        failure: SendFailure,
        reason: String,
    ): String {
        val prefix = if (mayHaveReachedChain(failure.code)) "" else SendCopy.failurePrefix
        return prefix + reason.replace("{hash}", failure.hash ?: "").replace("{label}", failure.detail ?: "")
    }

    /** True when a failure with [code] may still have put the write on chain, so its hash is kept. */
    fun mayHaveReachedChain(code: SendFailureCode): Boolean =
        when (code) {
            SendFailureCode.HASH_MISMATCH,
            SendFailureCode.SUBMISSION_INDETERMINATE,
            SendFailureCode.DEPLOYMENT_STATUS_UNKNOWN,
            SendFailureCode.DEPLOYMENT_UNCONFIRMED,
            SendFailureCode.DEPLOYMENT_THEN_INVOKE_UNCONFIRMED,
            -> true

            else -> false
        }
}

/** Integer halving of a base-10 string (floor), as the extension's `raw / 2n`. */
internal fun halve(decimal: String): String {
    var remainder = 0
    val digits = StringBuilder()
    for (character in decimal) {
        val digit = character.digitToIntOrNull() ?: return "0"
        val current = remainder * DECIMAL_RADIX + digit
        digits.append(current / 2)
        remainder = current % 2
    }
    return digits.trimStart('0').toString().ifEmpty { "0" }
}

private const val DECIMAL_RADIX = 10
