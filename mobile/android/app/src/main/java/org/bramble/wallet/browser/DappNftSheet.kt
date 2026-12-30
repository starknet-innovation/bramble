package org.bramble.wallet.browser

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import org.bramble.core.DappCard
import org.bramble.core.NftStandard
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.nft.nftsVisible
import org.bramble.wallet.ui.collectAccounts

/** A site's request to show an NFT. The card's token standard is the site's claim. */
@Composable
internal fun DappNftSheet(
    store: WalletStore,
    card: DappRequestSink.Card,
    decline: () -> Unit,
    leave: () -> Unit,
    approve: (String) -> Unit,
) {
    val nft = card.kind as? DappCard.WatchNft ?: return
    val account = store.collectAccounts().active?.takeIf { it.network == nft.network }
    val armed = approvalArmed(card.id)
    DappApprovalSheet(card, DappCopy.watchNftTitle) {
        StatusLine(networkName(nft.network))
        DappAddress(nft.contract)
        StatusLine("${DappCopy.watchNftTokenId} ${nft.tokenId}")
        StatusLine(if (nft.standard == NftStandard.ERC721) DappCopy.watchNftClaim721 else DappCopy.watchNftClaim1155)
        if (store.nftsVisible) {
            account?.let { DappAddress(it.address) }
            DappApprovalActions(
                DappCopy.watchNftAction,
                armed && !card.blocked && !store.busy.collectAsState().value && account != null,
                decline,
            ) {
                account?.let { approve(it.id) }
            }
            LeaveSite(leave)
        } else {
            PillButton(DappCopy.closeRequest, kind = PillKind.SECONDARY, onClick = decline)
        }
    }
}
