package org.bramble.wallet.send

import org.bramble.core.FeeAffordability
import org.bramble.core.FeeAmount
import org.bramble.core.FeeUnit
import org.bramble.core.GaslessOffer
import org.bramble.core.ReviewFlag
import org.bramble.core.TransferReview
import org.bramble.core.formatTokenAmount
import org.bramble.core.networkRejectionMessage
import java.math.BigInteger

// What the Send review's confirm face says beyond its facts list, as the extension's
// `transfer-review-markup.ts` (`reviewRisksHtml`) and `shared/review-render.ts`
// (`reviewFeeSection`): pure over the core plan's review, so the JVM tests hold it to the copy.

/** `.send-review-source` under a recipient resolved from a Starknet name. */
const val RESOLVED_SOURCE = "Resolved from Starknet ID"

/** `NEW_RECIPIENT_WARNING`: a name resolved to an address no listed row has. */
const val NEW_RECIPIENT_WARNING = "New recipient. Check the full address before you send."

/**
 * The review's warnings (`reviewRisksHtml`): the note that a name-resolved recipient is new, each
 * risk flag's message, then the note that a first send also deploys the account. Empty when there
 * is nothing to warn about, and the risks panel is then not shown at all.
 */
fun reviewRisks(
    review: TransferReview,
    newResolvedRecipient: Boolean = false,
): List<String> =
    listOfNotNull(NEW_RECIPIENT_WARNING.takeIf { newResolvedRecipient }) +
        review.flags.map(::flagMessage) +
        listOfNotNull(SendCopy.deployNote.takeIf { review.requiresDeployment })

/** One risk flag's alert line. */
private fun flagMessage(flag: ReviewFlag): String =
    when (flag) {
        ReviewFlag.SELF_TRANSFER -> SendCopy.selfTransfer
        ReviewFlag.TOKEN_CONTRACT_RECIPIENT -> SendCopy.tokenContractRecipient
        ReviewFlag.ADDRESS_POISONING -> SendCopy.poisonedRecipient
    }

/**
 * A gasless offer's control (`cost.fee.payUpTo`): "Pay up to 1.25 USDC". The amount is the core's
 * own formatting of the most the execution may take (`display`, "<amount> <label>").
 */
fun payUpTo(offer: GaslessOffer): String {
    val amount = offer.display.removeSuffix(" ${offer.label}")
    return SendCopy.payUpTo.replace("{amount}", amount).replace("{token}", offer.label)
}

/** The Cost box's content (`reviewFeeSection`), first matching state wins. */
sealed interface ReviewCost {
    /**
     * A quoted figure: [line] is "Estimated fee: …" (for a first send, the transaction and the
     * deployment together), [share] names the deployment's part of it, and [shortfall] warns that
     * the account's STRK does not cover it.
     */
    data class Figure(
        val line: String,
        val share: String?,
        val shortfall: Boolean,
    ) : ReviewCost

    /** No figure could be quoted: [message] says which, and the box offers a retry. */
    data class Failed(
        val message: String,
    ) : ReviewCost
}

/**
 * The Cost box for [review]. A first send quotes one combined figure, the transaction plus the
 * deployment ([total], `sumFeeEstimates` then `formatFeeEstimate`), with the deployment's share
 * under it; a pair [total] cannot add (unlike units) fails closed as "both fees" rather than
 * quoting half the cost. A fee the node refused (`feeRejection`, audit A12) reads as the core's
 * network-rejection sentence ([reject]) instead of the generic failure; node text, never logged.
 */
fun reviewCost(
    review: TransferReview,
    reject: (String) -> String = ::networkRejectionMessage,
    total: (FeeAmount, FeeAmount) -> String? = ::feeTotal,
): ReviewCost {
    val fee = review.fee
    val deployment = review.deploymentFee
    val shortfall = review.affordability == FeeAffordability.INSUFFICIENT
    val combined = if (fee != null && deployment != null) total(fee, deployment) else null
    val rejection = review.feeRejection?.let(reject)
    return when {
        review.requiresDeployment && deployment != null && combined != null -> {
            ReviewCost.Figure(
                SendCopy.feePrefix + combined,
                SendCopy.deploymentSharePrefix + deployment.display + SendCopy.deploymentShareSuffix,
                shortfall,
            )
        }

        review.requiresDeployment -> {
            ReviewCost.Failed(rejection ?: SendCopy.feesFailed)
        }

        fee != null -> {
            ReviewCost.Figure(SendCopy.feePrefix + fee.display, null, shortfall)
        }

        else -> {
            ReviewCost.Failed(rejection ?: SendCopy.feeFailed)
        }
    }
}

/** STRK's decimals, the scale of a FRI amount. */
private const val FRI_DECIMALS: UByte = 18u

/** `formatFri` keeps at most six fraction digits. */
private const val FRI_FRACTION_DIGITS: UByte = 6u

/**
 * `sumFeeEstimates` then `formatFeeEstimate` for two quoted fees: like units only (null
 * otherwise, or for a malformed amount); FRI reads as STRK through the core's `formatTokenAmount`,
 * any other unit as "<n> <UNIT>", exactly as the core writes [FeeAmount.display]. The core's review
 * carries each fee but not their sum, which is why the host adds them.
 */
fun feeTotal(
    left: FeeAmount,
    right: FeeAmount,
): String? {
    val sum =
        if (left.unit == right.unit) {
            runCatching { BigInteger(left.maxSpend) + BigInteger(right.maxSpend) }.getOrNull()?.toString()
        } else {
            null
        }
    return sum?.let { total ->
        when (left.unit) {
            FeeUnit.FRI -> {
                runCatching {
                    formatTokenAmount(
                        total,
                        FRI_DECIMALS,
                        FRI_FRACTION_DIGITS,
                    )
                }.getOrNull()?.let { "$it STRK" }
            }

            FeeUnit.WEI -> {
                "$total WEI"
            }
        }
    }
}
