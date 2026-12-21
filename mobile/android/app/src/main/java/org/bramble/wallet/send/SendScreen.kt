package org.bramble.wallet.send

import android.view.inputmethod.InputMethodManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSize
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.SecretField
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.TokenMark
import org.bramble.wallet.design.fillPress
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.makeSendModel
import org.bramble.wallet.ui.collectNetworkLabel
import org.bramble.wallet.ui.shortAddress

/**
 * Closes every flow onto the Activity tab, for a Send nested in another flow (the multisig create
 * flow's funding Send); `WalletShell` provides it. Outside the shell there is nothing to leave.
 */
internal val LocalShowActivity = staticCompositionLocalOf<() -> Unit> { {} }

internal val panelShape = RoundedCornerShape(BrambleRadius.lg)
internal val cardShape = RoundedCornerShape(BrambleRadius.xl)
internal val capsule = RoundedCornerShape(percent = 50)

/**
 * The Send journey in Compose, stage for stage with the iOS `SendFlowView` and the extension's
 * `send-views.ts`, built from the design components (FlowHeader, the one hardened field, pills,
 * panels) with the send stylesheet's geometry. All copy comes from the generated `SendCopy`; every
 * value shown is the core plan's. Routed from Home's Send tile and a token's Send (`WalletShell`,
 * `WalletKey.Send`, opening on [startToken]); [openAddressBook] takes the recipient stage's Save to the
 * address book, [manageTokens] opens the token list from the asset stage, and [viewActivity] leaves
 * every flow for the Activity tab. [prepared] is a journey its caller already set up (Fund's "Fund
 * from this wallet"). A routed journey is held by [SendViewModel], so a configuration change keeps
 * it; its plan is closed when the entry is popped, and on lock by `WalletStore`.
 */
@Composable
fun SendScreen(
    store: WalletStore,
    back: () -> Unit,
    viewActivity: () -> Unit,
    openAddressBook: (() -> Unit)? = null,
    manageTokens: (() -> Unit)? = null,
    startToken: String? = null,
    prepared: SendFlowModel? = null,
) {
    // A routed Send lives in its entry's ViewModel, so a configuration change keeps its input and
    // stage; a prepared one belongs to its caller's screen and closes with it.
    val held = if (prepared == null) viewModel { SendViewModel(store, startToken) } else null
    val model = held?.model ?: prepared
    if (model == null) {
        // Locked, or an account the core will not sign for (Home says why): nothing to show.
        LaunchedEffect(Unit) { back() }
        return
    }
    if (prepared != null) DisposableEffect(model) { onDispose { model.close() } }
    val scope = held?.viewModelScope ?: rememberCoroutineScope()
    // A journey its caller set up (Fund's funding Send) is drawn inside that caller's screen, so
    // system Back takes the header's rule: a step back, nothing while the plan is mid-flight.
    BackHandler(enabled = prepared != null) { stepBack(model, back) }
    // The address book lists the contacts as the core holds them now, not as last visited.
    LaunchedEffect(model) { store.coordination.refresh() }
    val saveContact =
        openAddressBook?.let { open ->
            { address: String ->
                store.coordination.contactDraft = address
                open()
            }
        }
    val scroll = rememberScrollState()
    // Review opens at its header, as iOS scrolls back to it: the amount card it replaces may have
    // been scrolled up under the keyboard.
    LaunchedEffect(model.stage) { if (model.stage == SendFlowModel.Stage.REVIEW) scroll.scrollTo(0) }
    Column(
        Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(model.title, network = store.collectNetworkLabel(), back = { stepBack(model, back) })
        when (model.stage) {
            SendFlowModel.Stage.RECIPIENT -> RecipientStage(store, model, saveContact)
            SendFlowModel.Stage.ASSET -> AssetStage(store, model, manageTokens)
            else -> StageContent(store, model, scope, back, viewActivity)
        }
        Spacer(Modifier.height(BrambleSpace.lg))
    }
}

/**
 * The body of [model]'s current stage from the amount on; [back] and [viewActivity] are the
 * outcomes' ways off it. Review, fee retry and status checks run on [scope], the journey's own, so
 * a recreation does not strand a stage mid-step.
 */
@Composable
private fun StageContent(
    store: WalletStore,
    model: SendFlowModel,
    scope: CoroutineScope,
    back: () -> Unit,
    viewActivity: () -> Unit,
) {
    val view = LocalView.current
    when (model.stage) {
        SendFlowModel.Stage.DETAILS, SendFlowModel.Stage.REVIEWING -> {
            DetailsStage(store, model) {
                // The amount field is a platform view: close its keyboard so Review is not covered.
                view.context
                    .getSystemService(InputMethodManager::class.java)
                    ?.hideSoftInputFromWindow(view.windowToken, 0)
                view.clearFocus()
                scope.launch { model.reviewSend() }
            }
        }

        SendFlowModel.Stage.REVIEW -> {
            model.review?.let { review ->
                ReviewStage(
                    store,
                    model,
                    review,
                    retry = { scope.launch { model.retryFee() } },
                    // Signing and posting outlive the screen: a lock or back must not strand a journaled send.
                    confirm = { store.appScope.launch { model.confirm() } },
                    pay = { offer -> store.appScope.launch { model.payFee(offer) } },
                )
            }
        }

        SendFlowModel.Stage.AUTHORIZING, SendFlowModel.Stage.BROADCASTING, SendFlowModel.Stage.CONFIRMING -> {
            WorkingStage()
        }

        SendFlowModel.Stage.PENDING, SendFlowModel.Stage.SUBMITTED, SendFlowModel.Stage.FAILED -> {
            SendOutcomeStage(store, model, scope, back, viewActivity)
        }

        SendFlowModel.Stage.RECIPIENT, SendFlowModel.Stage.ASSET -> {
            // Drawn by SendScreen, which holds their exits.
        }
    }
}

/** The header's back: leaves from the first and last stages, steps back inside the flow otherwise. */
private fun stepBack(
    model: SendFlowModel,
    back: () -> Unit,
) {
    when (model.stage) {
        SendFlowModel.Stage.RECIPIENT, SendFlowModel.Stage.SUBMITTED, SendFlowModel.Stage.PENDING -> {
            back()
        }

        SendFlowModel.Stage.ASSET,
        SendFlowModel.Stage.DETAILS,
        SendFlowModel.Stage.REVIEW,
        SendFlowModel.Stage.FAILED,
        -> {
            model.back()
        }

        else -> {
            // The working stages have no back step: the plan is mid-flight.
        }
    }
}

/** `.send-context-receipt`: `label · value` rows on a panel, split by full-width hairlines. */
@Composable
internal fun Receipt(
    rows: List<Pair<String, String>>,
    trailing: (@Composable (Int) -> Unit)? = null,
) {
    val skin = LocalSkin.current
    Column(
        Modifier
            .fillMaxWidth()
            .clip(
                panelShape,
            ).background(skin.panel, panelShape)
            .padding(horizontal = BrambleSpace.lg),
    ) {
        rows.forEachIndexed { index, (label, value) ->
            if (index > 0) Box(Modifier.fillMaxWidth().height(BrambleLayout.hairline).background(skin.hairline))
            SendLabelValue(
                BrambleSpace.md,
                Modifier.fillMaxWidth().heightIn(min = BrambleSize.rowCompact).semantics(mergeDescendants = true) {},
                label = { Text(label, color = skin.muted, style = textStyle(BrambleTypeScale.label)) },
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // Only the width the trailing control leaves, so a wrapping value never hides it.
                    Text(
                        value,
                        color = skin.text,
                        style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    trailing?.invoke(index)
                }
            }
        }
    }
}

/** The details stage: the accounts receipt, the amount card, and Review. */
@Composable
private fun DetailsStage(
    store: WalletStore,
    model: SendFlowModel,
    review: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        Eyebrow(SendCopy.accountsHeading)
        Receipt(
            listOf(
                SendCopy.fromLabel to model.account.displayName,
                SendCopy.toLabel to (model.recipientLabel ?: model.recipient?.let { shortAddress(it) } ?: "—"),
                SendCopy.networkLabel to store.collectNetworkLabel(),
            ),
        )
        AmountCard(model)
        StatusLine(model.amountError, StatusTone.DANGER)
        PillButton(
            if (model.stage == SendFlowModel.Stage.REVIEWING) SendCopy.preparing else SendCopy.reviewLabel,
            icon = BrambleIconName.SEND,
            busy = model.stage == SendFlowModel.Stage.REVIEWING,
            enabled = model.amount.isNotEmpty(),
            onClick = review,
        )
    }
}

/**
 * `.send-amount-card`: the card is the amount field, so it is flat, and an invalid amount turns
 * its fill and ink to the danger tones.
 */
@Composable
private fun AmountCard(model: SendFlowModel) {
    val skin = LocalSkin.current
    val invalid = model.amountError != null
    Column(
        Modifier
            .fillMaxWidth()
            .background(
                if (invalid) skin.dangerSoft else skin.panel,
                cardShape,
            ).padding(BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        AssetPill(model)
        Box(
            Modifier.fillMaxWidth().heightIn(min = BrambleLayout.sendAmountMin),
            contentAlignment = Alignment.CenterStart,
        ) {
            SecretField(
                value = model.amount,
                onValueChange = model::updateAmount,
                accessibilityLabel = SendCopy.amountLabel,
                kind = SecretKind.AMOUNT,
                placeholder = SendCopy.amountPlaceholder,
                textColor = if (invalid) skin.danger else skin.text,
                style = BrambleTypeScale.amount,
            )
        }
        SendLabelValue(
            BrambleSpace.sm,
            Modifier.fillMaxWidth(),
            stackedValueEnd = true,
            label = { Text(model.balanceLine, color = skin.muted, style = textStyle(BrambleTypeScale.caption)) },
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
                Shortcut(SendCopy.half, enabled = model.rawBalance != null) { model.fill(half = true) }
                Shortcut(SendCopy.max, enabled = model.rawBalance != null) { model.fill(half = false) }
            }
        }
        Text(
            SendCopy.estimatedValueUnavailable,
            color = skin.muted,
            textAlign = TextAlign.End,
            style = textStyle(BrambleTypeScale.caption),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** The selected token as a pressable capsule that opens the asset stage. */
@Composable
private fun AssetPill(model: SendFlowModel) {
    val skin = LocalSkin.current
    Row(
        Modifier
            .semantics(mergeDescendants = true) {
                contentDescription =
                    "${SendCopy.assetLabel} ${model.token.symbol}"
            }.fillPress(skin.elevated, skin.softPress, capsule, onClick = model::pickAsset)
            .heightIn(min = BrambleControl.hitSmall)
            .padding(horizontal = BrambleSpace.md),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TokenMark(model.token.address, model.token.symbol)
        Text(
            model.token.symbol,
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
        )
        BrambleIcon(BrambleIconName.CHEVRON_DOWN, skin.muted, BrambleSpace.lg)
    }
}

/** `.send-amount-shortcuts button`: a transparent small pill. */
@Composable
private fun Shortcut(
    title: String,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    val skin = LocalSkin.current
    Box(
        Modifier
            .fillPress(Color.Transparent, skin.softPress, capsule, enabled = enabled, onClick = onClick)
            .heightIn(min = BrambleControl.hitSmall)
            .padding(horizontal = BrambleSpace.sm),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            title,
            color = if (enabled) skin.text else skin.muted,
            style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
        )
    }
}

/**
 * A routed Send journey ([SendFlowModel]: the typed recipient and amount, the token, the stage and
 * the open plan), held in its Navigation 3 entry's ViewModelStore so a configuration change keeps
 * it. Never a secret: the input is public, and signing happens in the core by account id. Cleared
 * on pop and on lock (`AppViewModel.entryStores`), which closes the plan; null [model] while
 * locked or for an account the core will not sign for.
 */
class SendViewModel(
    store: WalletStore,
    startToken: String?,
) : ViewModel() {
    /** The journey, made once for the entry. */
    val model: SendFlowModel? = store.makeSendModel(startToken)

    override fun onCleared() {
        model?.close()
    }
}
