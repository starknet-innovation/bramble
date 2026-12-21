package org.bramble.wallet.ui.wallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import org.bramble.wallet.WalletStore
import org.bramble.wallet.send.RecoveryFlowModel

/**
 * Home's read-only flag's recovery action in progress ([RecoveryNoticeCard]), held in the dock
 * entry's ViewModelStore rather than by the card, so a submission outlives Home (a tab switch, a
 * flow pushed over the dock) and the flag stays busy until it ends. Public review data only; the
 * core signs by account id, and its plans are tracked on the store, so a lock closes them.
 *
 * A lock cancels and drops it in the same frame through [org.bramble.wallet.SessionGuard.onEnd]:
 * the dock entry is composed when the wallet locks, so its store is only marked for clearing and
 * [onCleared] would run a frame late. Cancelled, not only dropped: a review in flight then ends
 * quietly instead of toasting "Couldn't review the recovery" over the lock screen. A submission is
 * left to finish. Main-thread only.
 */
class RecoveryNoticeViewModel(
    store: WalletStore,
) : ViewModel() {
    /** The action on the flag, or null when none is open. */
    var model by mutableStateOf<RecoveryFlowModel?>(null)

    private val sessionEnd = store.session.onEnd(::cancel)

    private fun cancel() {
        model?.cancel()
        model = null
    }

    override fun onCleared() {
        sessionEnd.close()
        cancel()
    }
}
