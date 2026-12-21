package org.bramble.wallet.browser

import androidx.compose.runtime.Composable
import org.bramble.core.CoreException
import org.bramble.wallet.WalletStore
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
    val multisigs = store.coordination.multisigs
    val unreadable = lane.presented == DappPresented.Unreadable
    if (multisigs.isEmpty() && !unreadable) return
    val active = store.activeRecord?.displayName ?: DappCopy.connectAccount
    val options = listOf<Pair<String, String?>>(active to null) + multisigs.map { multisigName(it) to it.id }
    ActivitySelect(DappCopy.connectAccount, options, lane.presented.presentedMultisig(multisigs)?.id) { id ->
        try {
            lane.present(id, store.network)
        } catch (ignored: CoreException) {
            // Locked, or the multisig removed meanwhile: the choice stays as the sink re-read it.
        }
    }
    if (unreadable) StatusLine(DappCopy.presentedUnreadable, StatusTone.DANGER)
}
