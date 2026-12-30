package org.bramble.wallet.coordination

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kotlinx.coroutines.launch
import org.bramble.core.AccountRecord
import org.bramble.core.DeploymentState
import org.bramble.core.MultisigRecord
import org.bramble.core.multisigLimits
import org.bramble.wallet.WalletStore
import org.bramble.wallet.describe
import org.bramble.wallet.design.AccountAvatar
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Disclosure
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.IconButton
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.makeMultisigDeployModel
import org.bramble.wallet.send.DeployFlowModel
import org.bramble.wallet.send.LocalShowActivity
import org.bramble.wallet.send.SendFlowModel
import org.bramble.wallet.send.SendScreen
import org.bramble.wallet.ui.CopyButton
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.collectNetworkLabel

private val STEPS =
    listOf(
        MultisigSetupCopy.stepParticipants,
        MultisigSetupCopy.stepApproval,
        MultisigSetupCopy.stepFund,
        MultisigSetupCopy.stepDeploy,
    )
private const val PARTICIPANTS = 0
private const val APPROVAL = 1
private const val FUND = 2
private const val DEPLOY = 3

/** The create flow's editable state, held together so the stages read one place. */
private class MultisigDraft {
    var stage by mutableStateOf(PARTICIPANTS)
    var name by mutableStateOf("")
    var participants by mutableStateOf(listOf<MultisigParticipant>())
    var threshold by mutableStateOf("1")
    var deployer by mutableStateOf<String?>(null)
    var salt by mutableStateOf("0x0")
    var picking by mutableStateOf(false)
    var saved by mutableStateOf<MultisigRecord?>(null)

    /** The saved setup's deployment plan, quoted when Approval saves it; Deploy submits under it. */
    var deploy by mutableStateOf<DeployFlowModel?>(null)

    /** Fund's "Fund from this wallet" journey, shown over the flow until it leaves. */
    var funding by mutableStateOf<SendFlowModel?>(null)

    /** Back from that Send: Fund checks funding again on return, as `takeFundingReturn` does. */
    var fundingReturned by mutableStateOf(false)

    /** Whether the pinned class is declared: null while checking; [Declared.UNVERIFIED] on a failed read. */
    var declared by mutableStateOf<Declared?>(null)
    var result by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)

    /** Shows the funding Send over the flow. */
    fun openFunding(model: SendFlowModel) {
        fundingReturned = false
        funding = model
    }

    /** System Back from the picker to Participants. The funding Send handles its own Back (`SendScreen`). */
    fun back() {
        picking = false
    }

    /** Back to Fund, which checks funding again. */
    fun closeFunding() {
        funding = null
        fundingReturned = true
    }

    /** This wallet's accounts that may deploy: in the signer set, and not Braavos (see `deployers`). */
    fun localSigners(records: List<AccountRecord>) =
        MultisigSignerSources.deployers(records, participants.map { it.publicKeyX })

    /** The record id that signs for deployment (never an account index). */
    fun effectiveDeployer(records: List<AccountRecord>): String? {
        val local = localSigners(records)
        return deployer?.takeIf { id -> local.any { it.id == id } } ?: local.firstOrNull()?.id
    }
}

/** The pinned class's availability on the active network. */
private enum class Declared { YES, NO, UNVERIFIED }

/** Every co-signer source: this wallet's accounts and the address book's keyed contacts. */
@Composable
private fun knownParticipants(store: WalletStore): List<MultisigParticipant> =
    MultisigSignerSources.participants(
        store.collectAccounts().records,
        store.coordination.contacts
            .collectAsState()
            .value,
    )

/**
 * `multisig-deploy` (`journeys/multisig/multisig-deploy-view.ts`), port of the iOS
 * `CreateMultisigView`: Participants, Approval, Fund, Deploy. Leaving Approval saves the
 * undeployed setup (its commitment re-derives to the address) and quotes its DEPLOY_ACCOUNT
 * through the core's plan (`prepareMultisigDeployment`), so the flow can be closed and resumed by
 * [resumeId]. Fund names the quoted minimum; Deploy follows once the address holds it.
 */
@Composable
internal fun CreateMultisigScreen(
    store: WalletStore,
    resumeId: String?,
    back: () -> Unit,
) {
    val draft = remember { MultisigDraft() }
    LaunchedEffect(Unit) { load(store, draft, resumeId) }
    DisposableEffect(draft) { onDispose { draft.deploy?.close() } }
    val showActivity = LocalShowActivity.current
    // System Back leaves the picker for Participants, rather than popping the whole flow and
    // losing the draft and quote. The funding Send takes its own Back, so it can hold mid-flight.
    BackHandler(enabled = draft.funding == null && draft.picking, onBack = draft::back)
    draft.funding?.let { funding ->
        // As `bindTransferExits`: the receipt's "Deploy Multisignature Account" and leaving Send
        // return to Fund; "View activity" leaves the flow for the Activity tab.
        SendScreen(store, back = draft::closeFunding, viewActivity = showActivity, prepared = funding)
        return
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        if (draft.picking) {
            ParticipantPicker(
                store,
                knownParticipants(store),
                select = { add(draft, it) },
                unselect = { refused ->
                    draft.participants = draft.participants.filterNot { it.publicKeyX == refused.publicKeyX }
                },
            ) { draft.picking = false }
        } else {
            FlowHeader(
                if (resumeId == null) MultisigSetupCopy.listCreate else MultisigSetupCopy.deployCompleteTitle,
                MultisigSetupCopy.addSubtitle,
                store.collectNetworkLabel(),
                back = back,
            )
            if (draft.declared == Declared.NO) {
                Caption(MultisigSetupCopy.deployClassMissing)
            } else {
                Stages(store, draft, resumeId != null)
            }
        }
    }
}

/** The progress, the class check's status, and the current stage. */
@Composable
private fun Stages(
    store: WalletStore,
    draft: MultisigDraft,
    resumed: Boolean,
) {
    StepProgress(STEPS, draft.stage)
    if (draft.declared == null) StatusLine(MultisigSetupCopy.deployCheckingClass)
    if (draft.declared == Declared.UNVERIFIED) StatusLine(MultisigSetupCopy.deployClassUnverified, StatusTone.DANGER)
    when (draft.stage) {
        PARTICIPANTS -> {
            ParticipantsStage(store, draft, resumed)
        }

        APPROVAL -> {
            ApprovalStage(store, draft)
        }

        FUND -> {
            MultisigFundStage(store, draft.saved, draft.deploy, draft::openFunding, draft.fundingReturned) {
                draft.stage = DEPLOY
            }
        }

        else -> {
            MultisigDeployStage(store, draft.saved, draft.deploy)
        }
    }
}

/** Adds [participant] unless its key is already a signer or the set is full; returns the refusal. */
private fun add(
    draft: MultisigDraft,
    participant: MultisigParticipant,
): String? =
    when {
        draft.participants.any { it.publicKeyX == participant.publicKeyX } -> {
            MultisigSetupCopy.participantDuplicate
        }

        draft.participants.size >= multisigLimits().signers.toInt() -> {
            "Argent multisig threshold or signer count is invalid."
        }

        else -> {
            draft.participants = draft.participants + participant
            null
        }
    }

/** Restores a saved setup (or starts from the active account), then reads the pinned class. */
private suspend fun load(
    store: WalletStore,
    draft: MultisigDraft,
    resumeId: String?,
) {
    store.coordination.refresh()
    val record =
        resumeId?.let { id ->
            store.coordination.multisigs.value
                .firstOrNull { it.id == id }
        }
    val deployment = record?.deployment
    if (MultisigSignerSources.resumesAtApproval(record) && record != null && deployment != null) {
        val keys = deployment.config.signerPublicKeys
        val known = MultisigSignerSources.participants(store.records, store.coordination.contacts.value, keys)
        draft.participants =
            keys.map { key ->
                known.firstOrNull { it.publicKeyX == key } ?: MultisigSignerSources.setupParticipant(key)
            }
        draft.name = record.name.orEmpty()
        draft.threshold = deployment.config.threshold.toString()
        draft.salt = deployment.salt
        draft.saved = record
        draft.stage = APPROVAL
    } else {
        store.activeRecord?.let { draft.participants = MultisigSignerSources.participants(listOf(it), emptyList()) }
    }
    // A failed chain read leaves availability unverified.
    draft.declared =
        when (store.coordination.classDeclared()) {
            true -> Declared.YES
            false -> Declared.NO
            null -> Declared.UNVERIFIED
        }
}

@Composable
private fun ParticipantsStage(
    store: WalletStore,
    draft: MultisigDraft,
    resumed: Boolean,
) {
    val skin = LocalSkin.current
    val nameLimit = multisigLimits().nameLength.toInt()
    if (resumed) StatusLine(MultisigSetupCopy.deployRestored)
    BrambleField(
        MultisigSetupCopy.deployName,
        "",
        draft.name,
        { draft.name = it.take(nameLimit) },
        kind = SecretKind.ADDRESS,
    )
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            MultisigSetupCopy.deploySignerSet,
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.bold),
            modifier = Modifier.weight(1f),
        )
        Text(
            MultisigSignerSources.signerCount(draft.participants.size),
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
    }
    MenuGroup {
        draft.participants.forEachIndexed { index, participant ->
            if (index > 0) MenuDivider()
            SignerRow(store, participant, removable = draft.participants.size > 1) {
                draft.participants = draft.participants.filterNot { it.publicKeyX == participant.publicKeyX }
            }
        }
    }
    PillButton(MultisigSetupCopy.signersAddParticipant, kind = PillKind.SECONDARY, icon = BrambleIconName.PLUS) {
        draft.picking = true
    }
    val noLocal =
        draft
            .localSigners(
                store.collectAccounts().records,
            ).isEmpty()
    PillButton(MultisigSetupCopy.deployContinue, enabled = !noLocal) { draft.stage = APPROVAL }
    if (noLocal) StatusLine(MultisigSetupCopy.deployAddLocalSigner)
}

@Composable
private fun SignerRow(
    store: WalletStore,
    participant: MultisigParticipant,
    removable: Boolean,
    remove: () -> Unit,
) {
    val skin = LocalSkin.current
    Row(
        Modifier.padding(horizontal = BrambleSpace.md, vertical = BrambleSpace.xs),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AccountAvatar(participant.address ?: participant.publicKeyX)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(BrambleLayout.rowTextGap)) {
            Text(participant.label, color = skin.text, style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold))
            Text(participant.sourceLine(), color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        }
        CopyButton(store, participant.publicKeyX, MultisigSetupCopy.signersCopyKey.replace("{name}", participant.label))
        IconButton(
            BrambleIconName.X,
            MultisigSetupCopy.deployRemove.replace("{name}", participant.label),
            tint = skin.muted,
            enabled = removable,
            onClick = remove,
        )
    }
}

@Composable
private fun ApprovalStage(
    store: WalletStore,
    draft: MultisigDraft,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var advancedOpen by remember { mutableStateOf(false) }
    val records = store.collectAccounts().records
    val local = draft.localSigners(records)
    val deployer = draft.effectiveDeployer(records)
    if (local.isEmpty()) StatusLine(MultisigSetupCopy.deployNoSavedSigner, StatusTone.DANGER)
    BrambleField(
        MultisigSetupCopy.deployThreshold,
        "1",
        draft.threshold,
        { draft.threshold = it },
        kind = SecretKind.AMOUNT,
        hint = MultisigSetupCopy.deployThresholdHint,
    )
    Text(
        MultisigSetupCopy.deploySigner,
        color = skin.muted,
        style = textStyle(BrambleTypeScale.label, BrambleWeight.semibold),
    )
    MenuGroup {
        local.forEachIndexed { index, account ->
            if (index > 0) MenuDivider()
            MenuRow(
                null,
                account.displayName,
                value = "${MultisigSignerSources.familyLabel(account)} · ${account.shortAddress}",
                selected = account.id == deployer,
                chevron = false,
            ) {
                draft.deployer = account.id
            }
        }
    }
    Caption(MultisigSetupCopy.deploySignerHint)
    Disclosure(
        MultisigSetupCopy.deployAdvanced,
        advancedOpen,
        { advancedOpen = !advancedOpen },
        MultisigSetupCopy.deployDefaultSalt,
    ) {
        BrambleField(MultisigSetupCopy.deploySalt, "0x0", draft.salt, { draft.salt = it }, kind = SecretKind.ADDRESS)
    }
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        PillButton("Back", Modifier.weight(1f), PillKind.GHOST) { draft.stage = PARTICIPANTS }
        PillButton(
            MultisigSetupCopy.reviewDeployCheck,
            Modifier.weight(1f),
            busy = draft.busy,
            enabled = draft.declared == Declared.YES && deployer != null,
        ) { scope.launch { review(store, draft, deployer) } }
    }
    StatusLine(draft.result, StatusTone.DANGER)
}

/**
 * Validates the threshold, saves the undeployed setup and quotes its deployment, then opens Fund,
 * or Deploy when the address already holds the quoted minimum.
 */
private suspend fun review(
    store: WalletStore,
    draft: MultisigDraft,
    deployer: String?,
) {
    val count = draft.threshold.trim().toUIntOrNull()
    if (count == null || count < 1u || count > draft.participants.size.toUInt()) {
        draft.result = "Enter between 1 and ${draft.participants.size} signatures."
        return
    }
    if (deployer == null) return
    draft.busy = true
    runCatching {
        store.coordination.saveSetup(
            draft.name,
            draft.participants.map { it.publicKeyX },
            count,
            draft.salt.trim(),
            deployer,
        )
    }.onSuccess { record ->
        draft.saved = record
        draft.result = null
        draft.deploy?.close()
        val model = store.makeMultisigDeployModel(record.id, deployer)
        draft.deploy = model
        model?.open(DeploymentState.UNDEPLOYED)
        val fee = model?.fee
        val funded = fee != null && MultisigSignerSources.funded(strkBalance(store, record.address), fee)
        draft.stage = if (funded) DEPLOY else FUND
    }.onFailure { draft.result = describe(it) }
    draft.busy = false
}
