package org.bramble.wallet.coordination

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import org.bramble.core.ArgentMultisigPrediction
import org.bramble.core.DeploymentState
import org.bramble.core.MultisigRecord
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSize
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.capsule
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.makeFundingModel
import org.bramble.wallet.send.DeployFlowModel
import org.bramble.wallet.send.Outcome
import org.bramble.wallet.send.ReceiptCard
import org.bramble.wallet.send.SendFlowModel
import org.bramble.wallet.ui.collectNetworkInfo
import org.bramble.wallet.ui.shortAddress

// The create flow's progress and its last two stages, port of iOS `CoordinationControls.swift`
// (`StepProgress`) and `MultisigSetupStages.swift`.

/** Fraction digits shown for the funding balance. */
private const val FUNDING_FRACTION_DIGITS: UByte = 4u

/** `.multisig-deploy-progress`: numbered steps; the active one on accent, finished ones positive. */
@Composable
internal fun StepProgress(
    steps: List<String>,
    active: Int,
) {
    val skin = LocalSkin.current
    Box(Modifier.fillMaxWidth().semantics { contentDescription = MultisigSetupCopy.deployProgress }) {
        // The connector runs through the disc centres, behind the discs.
        Box(
            Modifier
                .fillMaxWidth()
                .padding(top = BrambleLayout.stepDisc / 2, start = BrambleSpace.xl, end = BrambleSpace.xl)
                .height(BrambleLayout.hairline)
                .background(skin.hairline),
        )
        Row(Modifier.fillMaxWidth()) {
            steps.forEachIndexed { index, label ->
                val (ink, fill) =
                    when {
                        index == active -> skin.accentText to skin.accent
                        index < active -> skin.positive to skin.positiveSoft
                        else -> skin.muted to skin.elevated
                    }
                Column(
                    Modifier.weight(1f).semantics(mergeDescendants = true) { selected = index == active },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
                ) {
                    Box(
                        Modifier.size(BrambleLayout.stepDisc).background(fill, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "${index + 1}",
                            color = ink,
                            style = textStyle(BrambleTypeScale.micro, BrambleWeight.semibold),
                        )
                    }
                    Text(
                        label,
                        color = if (index == active) skin.text else skin.muted,
                        style = textStyle(BrambleTypeScale.micro),
                    )
                }
            }
        }
    }
}

/**
 * `deploymentFundingStage`: the saved counterfactual address to fund, as a QR and a copyable line,
 * with the quoted minimum it must hold ("Send at least …"). "Fund from this wallet" hands [fund] a
 * Send journey from a chosen local account on that minimum (`bindDeploymentFunding`); "Check
 * funding" reads the balance (quoting again if no fee is in hand) and moves on to Deploy once the
 * address holds it; [returned] (back from that Send) runs the check on entry.
 */
@Composable
internal fun MultisigFundStage(
    store: WalletStore,
    record: MultisigRecord?,
    deploy: DeployFlowModel?,
    fund: (SendFlowModel) -> Unit,
    returned: Boolean = false,
    next: () -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var balance by remember { mutableStateOf<String?>(null) }
    var checking by remember { mutableStateOf(false) }
    val check: suspend (String) -> Unit = { address ->
        checking = true
        if (deploy != null && deploy.fee == null) deploy.open(DeploymentState.UNDEPLOYED)
        val raw = strkBalance(store, address)
        balance = fundingBalance(store, raw)
        checking = false
        val quoted = deploy?.fee
        if (quoted != null && MultisigSignerSources.funded(raw, quoted)) next()
    }
    // Back from the funding Send checks again, as the extension's `takeFundingReturn` does.
    LaunchedEffect(Unit) { if (returned) record?.address?.let { check(it) } }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            MultisigSetupCopy.fundTitle,
            color = skin.text,
            style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
            modifier = Modifier.weight(1f),
        )
        Box(
            Modifier
                .heightIn(min = BrambleSize.pill)
                .background(skin.elevated, capsule)
                .padding(horizontal = BrambleSpace.sm),
            contentAlignment = Alignment.Center,
        ) { Text("STRK", color = skin.text, style = textStyle(BrambleTypeScale.label, BrambleWeight.semibold)) }
    }
    val fee = deploy?.fee
    if (fee != null) {
        Caption(MultisigSetupCopy.fundSendAtLeast.replace("{minimum}", MultisigSignerSources.fundingMinimumText(fee)))
    } else {
        DeployStatus(deploy)
    }
    record?.address?.let { address ->
        FundingAddress(store, address, MultisigSetupCopy.fundCopyAddress, MultisigSetupCopy.fundQrLabel)
        LocalFunding(store, address, record.name, deploy, fund)
        PillButton(MultisigSetupCopy.fundCheck, kind = PillKind.SECONDARY, busy = checking) {
            scope.launch { check(address) }
        }
        StatusLine(balance)
    }
}

/**
 * The extension's local funding controls: "Fund from" over `fundingSources`, then "Fund from this
 * wallet", which opens Send to [address] on STRK and the funding minimum (`openFunding`). Send
 * still reviews it and asks to confirm.
 */
@Composable
private fun LocalFunding(
    store: WalletStore,
    address: String,
    name: String?,
    deploy: DeployFlowModel?,
    fund: (SendFlowModel) -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var source by remember { mutableStateOf<String?>(null) }
    var opening by remember { mutableStateOf(false) }
    val accounts by store.accounts.collectAsState()
    val sources = MultisigFunding.fundingSources(accounts.records)
    val selected =
        source?.takeIf { id -> sources.any { it.id == id } }
            ?: MultisigFunding.defaultFundingSource(sources, accounts.active?.id)
    val strk = store.collectNetworkInfo().tokens.any { it.symbol == "STRK" }
    Text(
        MultisigSetupCopy.fundFrom,
        color = skin.muted,
        style = textStyle(BrambleTypeScale.label, BrambleWeight.semibold),
    )
    MenuGroup {
        sources.forEachIndexed { index, account ->
            if (index > 0) MenuDivider()
            MenuRow(
                null,
                MultisigFunding.fundingLabel(account),
                selected = account.id == selected,
                chevron = false,
            ) { source = account.id }
        }
    }
    PillButton(
        MultisigSetupCopy.fundFromWallet,
        icon = BrambleIconName.SEND,
        busy = opening,
        enabled = selected != null && strk,
    ) {
        val from = selected
        if (from == null || !strk) {
            store.showToast(MultisigSetupCopy.fundNoLocalAccount)
        } else {
            scope.launch {
                opening = true
                val amount = deploy?.fee?.let(MultisigSignerSources::fundingAmount)
                val label = name ?: MultisigSetupCopy.reviewDeployNewMultisig
                val model = store.makeFundingModel(from, address, label, amount)
                opening = false
                if (model == null) store.showToast(MultisigSetupCopy.fundOpenFailed) else fund(model)
            }
        }
    }
}

/** [address]'s raw STRK balance in base units, or null when the read fails. */
internal suspend fun strkBalance(
    store: WalletStore,
    address: String,
): String? = runCatching { store.rpc.balances(address, store.networkInfo)["STRK"] }.getOrNull()

/** "Balance: N STRK" for a [raw] balance, or the retry line when the read failed. */
private fun fundingBalance(
    store: WalletStore,
    raw: String?,
): String {
    val strk = store.networkInfo.tokens.firstOrNull { it.symbol == "STRK" }
    val amount =
        if (strk == null || raw == null) {
            null
        } else {
            runCatching { formatTokenAmount(raw, strk.decimals, FUNDING_FRACTION_DIGITS) }.getOrNull()
        }
    return amount?.let { "Balance: $it STRK" } ?: "Balance could not be checked. Try again shortly."
}

/**
 * The deployment plan's progress line: the extension's "Preparing exact deployment fee…" and
 * "Submitting exact reviewed deployment…", else the plan's own failure.
 */
@Composable
private fun DeployStatus(deploy: DeployFlowModel?) {
    when (deploy?.stage) {
        DeployFlowModel.Stage.QUOTING -> StatusLine(MultisigSetupCopy.deployPreparingFee)
        DeployFlowModel.Stage.SUBMITTING -> StatusLine(MultisigSetupCopy.deploySubmitting)
        DeployFlowModel.Stage.ALREADY_DEPLOYED -> StatusLine(MultisigSetupCopy.deployAlreadyDeployed)
        else -> StatusLine(deploy?.problem, StatusTone.DANGER)
    }
}

/**
 * `deploymentReviewMarkup`: the outcome, the frozen setup (address, threshold, signers, salt),
 * what cannot change afterwards, and the quoted fee; Deploy submits under that quote through the
 * core's plan, then `deploymentSubmittedMarkup` (submitted, not confirmed).
 */
@Composable
internal fun MultisigDeployStage(
    store: WalletStore,
    record: MultisigRecord?,
    deploy: DeployFlowModel?,
) {
    // Declared before the SUBMITTED early return: leaving composition there would cancel the
    // deploy coroutine mid-watch, and a rejected or reverted deployment would never be shown.
    val scope = rememberCoroutineScope()
    if (deploy?.stage == DeployFlowModel.Stage.SUBMITTED) {
        val open = LocalMultisigOpen.current
        Outcome(
            BrambleIconName.CHECK,
            LocalSkin.current.positive,
            MultisigSetupCopy.deployedInProgress,
            kicker = MultisigSetupCopy.deployedSubmitted,
            message = MultisigSetupCopy.deployedSaved,
            detail = {
                ReceiptCard(store, summary = null, hash = deploy.hash)
                StatusLine(deploy.problem, StatusTone.DANGER)
            },
        ) {
            record?.let { PillButton(MultisigSetupCopy.deployedOpen) { open(MultisigFlow.Account(it.id)) } }
        }
        return
    }
    record?.deployment?.let { DeploymentReview(it) }
    deploy?.fee?.let {
        Text(
            MultisigSetupCopy.reviewDeployMaxFee.replace("{fee}", it.display),
            color = LocalSkin.current.text,
            style = textStyle(BrambleTypeScale.body),
        )
    }
    val working = deploy?.stage == DeployFlowModel.Stage.QUOTING || deploy?.stage == DeployFlowModel.Stage.SUBMITTING
    PillButton(
        MultisigSetupCopy.reviewDeployDeploy,
        busy = working,
        enabled = deploy?.stage == DeployFlowModel.Stage.READY,
    ) { scope.launch { deploy?.deploy() } }
    DeployStatus(deploy)
}

/** The outcome, the frozen setup, and what cannot change after deployment. */
@Composable
private fun DeploymentReview(deployment: ArgentMultisigPrediction) {
    val signers = deployment.config.signerPublicKeys
    Text(
        MultisigSetupCopy.reviewDeployOutcome
            .replace("{threshold}", deployment.config.threshold.toString())
            .replace("{total}", signers.size.toString()),
        color = LocalSkin.current.text,
        style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
    )
    MenuGroup {
        ReviewRow(MultisigSetupCopy.reviewDeployPredicted, shortAddress(deployment.address))
        MenuDivider()
        ReviewRow(MultisigSetupCopy.reviewDeployThreshold, "${deployment.config.threshold} of ${signers.size}")
        signers.forEachIndexed { index, key ->
            MenuDivider()
            ReviewRow("Signer ${index + 1}", shortAddress(key))
        }
        MenuDivider()
        ReviewRow(MultisigSetupCopy.reviewDeploySalt, deployment.salt)
    }
    Caption(MultisigSetupCopy.reviewDeployConsequence)
}

@Composable
private fun ReviewRow(
    label: String,
    value: String,
) {
    val skin = LocalSkin.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = BrambleLayout.reviewRowMin)
            .padding(horizontal = BrambleSpace.lg)
            .semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = skin.muted, style = textStyle(BrambleTypeScale.body), modifier = Modifier.weight(1f))
        Text(value, color = skin.text, style = textStyle(BrambleTypeScale.body, mono = true))
    }
}
