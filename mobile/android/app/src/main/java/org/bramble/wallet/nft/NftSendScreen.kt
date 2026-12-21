package org.bramble.wallet.nft

import androidx.activity.compose.BackHandler
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import org.bramble.core.AccountRecord
import org.bramble.core.NftException
import org.bramble.core.NftGalleryItem
import org.bramble.core.TransferPlan
import org.bramble.core.validateRecipient
import org.bramble.wallet.AllowanceReads
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.drive
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.feeBalance
import org.bramble.wallet.makeSendModel
import org.bramble.wallet.send.CostBox
import org.bramble.wallet.send.RisksPanel
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.send.SendFlowModel
import org.bramble.wallet.send.SendFlowModel.Stage
import org.bramble.wallet.send.SendOutcomeStage
import org.bramble.wallet.send.WorkingStage
import org.bramble.wallet.send.back
import org.bramble.wallet.send.close
import org.bramble.wallet.send.reviewCost
import org.bramble.wallet.send.startReview
import org.bramble.wallet.ui.collectNetworkLabel

/** Runs the NFT preflight before handing over to Send's existing plan, confirmation and receipt. */
@Composable
internal fun NftSendScreen(
    store: WalletStore,
    item: NftGalleryItem,
    account: AccountRecord,
    viewActivity: () -> Unit,
    done: (Boolean) -> Unit,
) {
    // The gallery's own ViewModel in this entry, so a sent NFT leaves the list.
    val gallery = viewModel { NftGalleryViewModel(store) }
    val model = remember(account.id, item.id) { store.makeSendModel() } ?: return
    val input = remember(model) { NftRecipient(store, item, model) }
    val scope = rememberCoroutineScope()
    val close = { done(model.stage == Stage.SUBMITTED) }
    val back = { goBack(model, close) }
    DisposableEffect(model) { onDispose { model.close() } }
    BackHandler(onBack = back)
    LaunchedEffect(model.stage) {
        if (model.stage == Stage.SUBMITTED) {
            gallery.refresh(account.id)
        }
    }

    FlowHeader("Send NFT", network = store.collectNetworkLabel(), back = back)
    when (model.stage) {
        Stage.RECIPIENT, Stage.DETAILS, Stage.ASSET -> {
            NftRecipientForm(input, item, account.address) { scope.launch { input.prepare() } }
        }

        Stage.REVIEW -> {
            NftReview(model, input.address, input.canSend, retry = {
                scope.launch { model.retryFee() }
            }) { scope.launch { input.confirm() } }
        }

        Stage.REVIEWING, Stage.AUTHORIZING, Stage.BROADCASTING, Stage.CONFIRMING -> {
            WorkingStage()
        }

        Stage.PENDING, Stage.SUBMITTED, Stage.FAILED -> {
            SendOutcomeStage(store, model, scope, close, viewActivity, nft = true)
        }
    }
}

private fun goBack(
    model: SendFlowModel,
    done: () -> Unit,
) {
    when (model.stage) {
        Stage.REVIEW -> model.back()
        Stage.AUTHORIZING, Stage.BROADCASTING, Stage.CONFIRMING -> Unit
        else -> done()
    }
}

@Composable
private fun NftRecipientForm(
    input: NftRecipient,
    item: NftGalleryItem,
    sender: String,
    proceed: () -> Unit,
) {
    NftAddress(sender)
    StatusLine(nftName(item))
    BrambleField(
        SendCopy.toRowLabel,
        "Starknet address",
        input.address,
        input::edit,
        kind = SecretKind.ADDRESS,
        invalid = input.error != null,
        hint = input.error,
    )
    PillButton(
        SendCopy.reviewLabel,
        icon = BrambleIconName.SEND,
        enabled =
            !input.preparing && input.address.isNotEmpty(),
        onClick = proceed,
    )
    if (input.preparing) CircularProgressIndicator(color = LocalSkin.current.accent)
}

@Composable
private fun NftReview(
    model: SendFlowModel,
    recipient: String,
    canSend: Boolean,
    retry: () -> Unit,
    confirm: () -> Unit,
) {
    val review = model.review ?: return
    NftAddress(model.account.address)
    NftAddress(recipient)
    model.reviewedCalls.forEach { call ->
        StatusLine(call.summary)
        NftAddress(call.contractAddress)
    }
    CostBox(reviewCost(review), retry = retry)
    RisksPanel(model.callRisks + listOfNotNull(SendCopy.deployNote.takeIf { review.requiresDeployment }))
    StatusLine(model.reviewBlock, StatusTone.DANGER)
    PillButton(
        SendCopy.confirmLabel,
        icon = BrambleIconName.CHECK,
        enabled = review.canConfirm && canSend,
        onClick = confirm,
    )
}

private class NftRecipient(
    private val store: WalletStore,
    private val item: NftGalleryItem,
    private val model: SendFlowModel,
) {
    var address by mutableStateOf("")
        private set
    var preparing by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    val canSend get() =
        store.nftsVisible &&
            store.activeRecord?.id == model.account.id &&
            item.network == model.account.network

    fun edit(input: String) {
        if (!preparing) {
            address = input
            error = null
        }
    }

    suspend fun prepare() {
        if (preparing || !canSend) return
        val canonical = validateRecipient(address)
        if (canonical == null) {
            error = SendCopy.invalidRecipient
            return
        }
        address = canonical
        error = null
        preparing = true
        try {
            preparePlan(canonical)?.let { model.startReview(it, nft = true) }
        } catch (refused: NftException.Refused) {
            error = friendlyError(refused.reason)
        } catch (_: NftException) {
            error = "Couldn't review the NFT transfer."
        } finally {
            preparing = false
        }
    }

    private suspend fun preparePlan(recipient: String): TransferPlan? {
        val account = model.account
        val transfer =
            store.walletCore.prepareNftTransfer(
                account.id,
                item.contract,
                item.tokenId,
                recipient,
                store.portfolio.preferences,
            )
        store.portfolio.reads.drive(
            AllowanceReads(transfer::nextCalls, transfer::accept, transfer::restart),
            model.network,
        )
        currentCoroutineContext().ensureActive()
        if (!canSend) return null
        return transfer.plan(
            store.feeBalance.takeIf {
                store.portfolio.scope.value
                    ?.accountId == account.id
            },
        )
    }

    suspend fun confirm() {
        if (canSend) {
            store.scheduleIdleLock()
            model.confirm()
            store.portfolio.reloadActivity()
        }
    }
}
