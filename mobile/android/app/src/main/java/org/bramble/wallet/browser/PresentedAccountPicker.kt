package org.bramble.wallet.browser

import androidx.compose.runtime.Composable
import kotlinx.coroutines.launch
import org.bramble.core.CoreException
import org.bramble.wallet.WalletStore
import org.bramble.wallet.coordination.refreshShared
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.ui.wallet.ActivitySelect

/**
 * Which account sites see (wallet-core `docs/dapp-host.md`, "A presented multisig"), as iOS
 * `PresentedAccountPicker`: the active account or one of this network's saved multisigs, as the
 * extension's account drawer chooses it. Shown only when there is a multisig to choose, or the saved
 * choice cannot be opened; then sites see no account until the person picks one, and picking the
 * active account replaces the file. After a change the open page hears `accountsChanged`.
 */
@Composable
internal fun PresentedAccountPicker(
    store: WalletStore,
    sink: DappRequestSink,
) {
    val lane = sink.multisig
    // Only this network's: just after a switch the list can still hold the last network's.
    val multisigs = store.coordination.multisigs.filter { it.network == store.network }
    val unreadable = lane.presented == DappPresented.Unreadable
    val loading = lane.presented.multisigLoading(multisigs, store.network)
    if (multisigs.isEmpty() && !unreadable && !loading) return
    val active = if (loading) "" else store.activeRecord?.displayName ?: DappCopy.connectAccount
    val options = listOf<Pair<String, String?>>(active to null) + multisigs.map { multisigName(it) to it.id }
    ActivitySelect(DappCopy.connectAccount, options, lane.presented.presentedMultisig(multisigs)?.id) { id ->
        try {
            lane.present(id, store.network)
            // A card needs the multisig's signers: read them now (silent on failure).
            if (id != null) store.appScope.launch { store.coordination.refreshShared(id) }
        } catch (ignored: CoreException) {
            // Locked, or the multisig removed meanwhile: the choice stays as the sink re-read it.
        }
    }
    if (unreadable) StatusLine(DappCopy.presentedUnreadable, StatusTone.DANGER)
}

/**
 * The active network's multisigs for the choice, then a presented one's signers, which its cards
 * need (a multisig never opened has none yet). Silent on failure.
 */
internal suspend fun refreshPresented(store: WalletStore) {
    store.coordination.refresh()
    (store.dappRequests.multisig.presented as? DappPresented.Multisig)?.let {
        store.coordination.refreshShared(it.id)
    }
}
