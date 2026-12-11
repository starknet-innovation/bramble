package org.bramble.wallet.send

import org.bramble.core.FeeAmount

/**
 * What the deploy form shows for one moment of [DeployFlowModel]: the status line under the
 * button, the Cost box's line, and the button itself.
 *
 * @property status "Estimating fee…" or "Submitting deployment…" while the plan works, else null.
 * @property cost the quoted "Maximum network fee: …", or the reason there is none; null for nothing.
 * @property costFailed true when [cost] is a failure, shown in the danger tone.
 * @property button the one button's label: Deploy, or "Account already deployed".
 * @property enabled whether the button can be pressed.
 * @property busy whether the button shows its spinner.
 * @property showsButton false while held: there is nothing to press.
 */
data class DeployView(
    val status: String?,
    val cost: String?,
    val costFailed: Boolean,
    val button: String,
    val enabled: Boolean,
    val busy: Boolean,
    val showsButton: Boolean = true,
)

/**
 * The form for [stage], with the quoted [fee] or the [problem] that stands in for it; a [sponsor]
 * who pays replaces the fee line with "Network fee: paid by the {sponsor}".
 */
fun deployView(
    stage: DeployFlowModel.Stage,
    fee: FeeAmount?,
    problem: String?,
    sponsor: String? = null,
): DeployView {
    val quoting = stage == DeployFlowModel.Stage.QUOTING
    val submitting = stage == DeployFlowModel.Stage.SUBMITTING
    val paid = sponsor?.let { SendCopy.deploySponsored.replace("{sponsor}", it) }
    val cost = fee?.let { paid ?: (SendCopy.maximumFeePrefix + it.display) } ?: problem
    return when (stage) {
        DeployFlowModel.Stage.ALREADY_DEPLOYED -> {
            DeployView(null, null, false, SendCopy.alreadyDeployed, enabled = false, busy = false)
        }

        // Deploying: the sentence alone, with no Cost box and nothing to press.
        DeployFlowModel.Stage.HELD -> {
            val held = SendCopy.failureDeploymentInProgress
            DeployView(held, null, false, SendCopy.deployButton, enabled = false, busy = false, showsButton = false)
        }

        else -> {
            DeployView(
                status =
                    when {
                        quoting -> SendCopy.deployEstimating
                        submitting -> SendCopy.deploySubmitting
                        else -> null
                    },
                cost = cost.takeUnless { quoting },
                costFailed = fee == null && problem != null,
                button = SendCopy.deployButton,
                enabled = stage == DeployFlowModel.Stage.READY,
                busy = quoting || submitting,
            )
        }
    }
}

/** The receipt's title and body: "submitted" until the chain confirms, then "deployed". */
fun deployReceipt(confirmed: Boolean): Pair<String, String?> =
    if (confirmed) {
        SendCopy.deployConfirmedTitle to SendCopy.deployConfirmedBody
    } else {
        SendCopy.deploySubmittedTitle to null
    }
