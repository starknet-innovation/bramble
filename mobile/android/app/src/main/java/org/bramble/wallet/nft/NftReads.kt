package org.bramble.wallet.nft

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.bramble.core.AccountRecord
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.NftGallery
import org.bramble.core.NftGalleryView
import org.bramble.core.RpcReply
import org.bramble.core.RpcRequest
import org.bramble.core.ScanStep
import org.bramble.wallet.BuildConfig
import org.bramble.wallet.WalletStore
import org.bramble.wallet.endpointNetwork
import org.bramble.wallet.portfolio.PortfolioReads

/** Moves only when core restarts the proof, keeping chain verification on the current endpoint. */
internal class NftWatchEndpoint(
    private val urls: List<String>,
) {
    private var index = 0
    private var verified: Boolean? = null
    val hasNext get() = index + 1 < urls.size

    fun advance() {
        index++
        verified = null
    }

    suspend fun send(
        call: RpcRequest,
        network: NetworkId,
        reads: PortfolioReads,
    ): RpcReply {
        val unanswered = RpcReply(call.id, 0u, null)
        val url = urls.getOrNull(index) ?: return unanswered
        if (verified == null) verified = reads.verify(url, network)
        return if (verified == true) reads.send(call, url) else unanswered
    }
}

/** App Store 3.1.1 review is required before enabling NFT screens in release builds. */
internal val WalletStore.nftsVisible: Boolean
    get() = BuildConfig.DEBUG && runCatching { walletCore.nftsShown() }.getOrDefault(false)

internal suspend fun WalletStore.loadNftGallery(account: AccountRecord): NftGalleryView {
    val run = walletCore.nftGallery(account.id, portfolio.preferences, true)
    return portfolio.reads.gallery(run, endpointNetwork(account.network, walletCore))
}

/** Drive core-owned discovery, ownership and metadata, accepting every reply for partial coverage. */
internal suspend fun PortfolioReads.gallery(
    run: NftGallery,
    network: NetworkInfo,
): NftGalleryView {
    fetchNftDocuments(run)
    var calls = run.nextCalls()
    for (url in network.rpcUrls) {
        currentCoroutineContext().ensureActive()
        if (calls.isEmpty()) break
        if (verify(url, network.network)) calls = galleryAt(run, calls, url)
    }
    fetchNftDocuments(run)
    return run.finish()
}

private suspend fun PortfolioReads.galleryAt(
    run: NftGallery,
    calls: List<RpcRequest>,
    url: String,
): List<RpcRequest> {
    var pending = calls
    while (pending.isNotEmpty()) {
        currentCoroutineContext().ensureActive()
        val steps = sendAll(pending, url).map(run::accept)
        fetchNftDocuments(run)
        if (ScanStep.TRANSPORT in steps) {
            run.restart()
            return run.nextCalls()
        }
        pending = run.nextCalls()
    }
    return emptyList()
}

private suspend fun PortfolioReads.fetchNftDocuments(run: NftGallery) {
    for (call in run.httpRequests()) {
        currentCoroutineContext().ensureActive()
        run.acceptHttp(call.key, transport.perform(call.request))
    }
}

/** A gallery snapshot is scoped to the exact account and discarded on lock. */
internal data class AccountNftGallery(
    val accountId: String,
    val loading: Boolean = true,
    val view: NftGalleryView? = null,
)

/** A save or manual refresh replaces the snapshot, discarding overtaken reads. */
internal suspend fun WalletStore.refreshNftGallery(accountId: String) {
    val account = activeRecord?.takeIf { nftsVisible && it.id == accountId } ?: return
    val ticket = ++nftGalleryRevision
    nftGallery = AccountNftGallery(accountId)
    val view =
        try {
            loadNftGallery(account)
        } catch (_: org.bramble.core.NftException) {
            null
        }
    if (ticket == nftGalleryRevision && activeRecord?.id == accountId && nftsVisible) {
        nftGallery = AccountNftGallery(accountId, loading = false, view = view)
    }
}
