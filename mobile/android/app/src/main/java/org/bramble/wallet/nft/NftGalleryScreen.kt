package org.bramble.wallet.nft

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.viewmodel.compose.viewModel
import org.bramble.core.AccountRecord
import org.bramble.core.NftCoverage
import org.bramble.core.NftGalleryItem
import org.bramble.core.NftGalleryView
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.collectNetworkLabel

/** A scoped gallery with detail and transfer screens using the same verified identity. */
@Composable
internal fun NftGalleryScreen(
    store: WalletStore,
    viewActivity: () -> Unit,
    back: () -> Unit,
) {
    val account = store.collectAccounts().active?.takeIf { store.nftsVisible } ?: return
    key(account.id) { AccountGallery(store, account, viewActivity, back) }
}

@Composable
private fun AccountGallery(
    store: WalletStore,
    account: AccountRecord,
    viewActivity: () -> Unit,
    back: () -> Unit,
) {
    var selected by remember { mutableStateOf<NftGalleryItem?>(null) }
    var sending by remember { mutableStateOf(false) }
    val item = selected
    val closeItem = { selected = null }
    val held = viewModel { NftGalleryViewModel(store) }
    // A recreation keeps the snapshot (or the read in flight) for this account: no second read.
    LaunchedEffect(account.id) { if (held.gallery?.accountId != account.id) held.refresh(account.id) }
    BackHandler(enabled = item != null && !sending, onBack = closeItem)
    key(item?.id, sending) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(BrambleSpace.xl),
            verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
        ) {
            when {
                item == null -> {
                    GalleryList(store, held, account, back) { selected = it }
                }

                sending -> {
                    NftSendScreen(store, item, account, viewActivity) { submitted ->
                        sending = false
                        if (submitted) selected = null
                    }
                }

                else -> {
                    NftDetail(store, item, closeItem) { sending = true }
                }
            }
        }
    }
}

@Composable
private fun GalleryList(
    store: WalletStore,
    held: NftGalleryViewModel,
    account: AccountRecord,
    back: () -> Unit,
    select: (NftGalleryItem) -> Unit,
) {
    val state = held.gallery?.takeIf { it.accountId == account.id }
    FlowHeader("NFTs", network = store.collectNetworkLabel(), back = back)
    if (state?.loading != false) {
        CircularProgressIndicator(
            Modifier.semantics { contentDescription = "Loading NFTs" },
            color = LocalSkin.current.accent,
        )
    } else {
        StatusLine(nftCoverageMessage(state.view))
        val nfts = state.view?.nfts.orEmpty()
        if (nfts.isNotEmpty()) {
            MenuGroup {
                nfts.forEachIndexed { index, item ->
                    if (index > 0) MenuDivider()
                    MenuRow(BrambleIconName.IMAGE, nftName(item)) { select(item) }
                }
            }
        }
        PillButton("Refresh", icon = BrambleIconName.REFRESH, kind = PillKind.SECONDARY) {
            held.refresh(account.id)
        }
    }
}

@Composable
private fun NftDetail(
    store: WalletStore,
    item: NftGalleryItem,
    back: () -> Unit,
    send: () -> Unit,
) {
    FlowHeader(nftName(item), network = store.collectNetworkLabel(), back = back)
    NftImage(item, store.portfolio.transport)
    if (item.collection.isNotEmpty()) StatusLine(item.collection)
    NftAddress(item.contract)
    if (item.name.isNotEmpty()) StatusLine("Token ID ${item.tokenId}")
    item.details?.let { details ->
        if (details.description.isNotEmpty()) StatusLine(details.description)
        details.attributes.forEach { trait -> StatusLine("${trait.traitType} · ${trait.value}") }
    }
    PillButton("Send this NFT", icon = BrambleIconName.SEND, onClick = send)
}

@Composable
internal fun NftAddress(address: String) {
    SelectionContainer {
        Text(address, color = LocalSkin.current.text, style = textStyle(BrambleTypeScale.mono, mono = true))
    }
}

internal fun nftName(item: NftGalleryItem): String = item.name.ifEmpty { "Token ID ${item.tokenId}" }

/** A short or empty discovery result is authoritative only when the core says it was complete. */
internal fun nftCoverageMessage(view: NftGalleryView?): String? =
    when (view?.coverage) {
        NftCoverage.COMPLETE -> "No NFTs found for this account.".takeIf { view.nfts.isEmpty() }
        NftCoverage.INCOMPLETE -> "This list may be missing some NFTs."
        NftCoverage.NONE -> "Only NFTs you watch are shown."
        NftCoverage.UNAVAILABLE -> "Couldn't load the NFT list. Only NFTs you watch are shown."
        null -> "Couldn't load the NFT list."
    }
