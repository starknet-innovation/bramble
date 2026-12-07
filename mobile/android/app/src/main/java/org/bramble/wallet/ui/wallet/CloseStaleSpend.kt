package org.bramble.wallet.ui.wallet

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import org.bramble.wallet.WalletStore

/**
 * The flow stack does not survive recreation (rotation, theme), so a spend left on the store by the
 * old journey would reopen on the next privacy entry. Closing it leaves a confirmed run settling in
 * the store's scope.
 */
@Composable
internal fun CloseStaleSpend(store: WalletStore) {
    LaunchedEffect(Unit) {
        store.spend?.let {
            it.close()
            store.spend = null
        }
    }
}
