package org.bramble.wallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.ViewModelStoreProvider
import kotlinx.coroutines.launch
import org.bramble.wallet.ui.wallet.WalletKey

/**
 * App-level UI state, scoped to the activity: the wallet's Navigation 3 back stack, the dock tab,
 * the toast, and Unlock's biometric notice. [WalletStore] stays the bridge to the core and never
 * sees this class; what its actions want shown arrives through [WalletStore.events], which buffers
 * while no activity is collecting, so a toast raised during recreation is shown by the next one.
 * Main-thread only.
 */
class AppViewModel(
    store: WalletStore,
) : ViewModel() {
    /** The selected dock tab; back to Home in the same frame as every lock ([SessionGuard.onEnd]). */
    var tab by mutableStateOf(Tab.HOME)

    /** A transient message shown as a toast; an error unless [toastPositive]. */
    var toast by mutableStateOf<String?>(null)
        private set

    /** True when [toast] is a confirmation rather than an error. */
    var toastPositive by mutableStateOf(false)
        private set

    /** Set when biometrics were invalidated, so the unlock screen can say why; cleared on unlock. */
    var biometricNotice by mutableStateOf<String?>(null)
        private set

    /**
     * The wallet's back stack, [WalletKey.Dock] at the root. Held in memory only, never in the
     * saved-instance Bundle (T10): it survives a configuration change, a process death returns to
     * Home, and every lock clears it in the same frame (T3).
     */
    val stack = mutableStateListOf<WalletKey>(WalletKey.Dock)

    /**
     * The ViewModelStores of the stack's entries. A pop clears its entry's store; every lock marks
     * them all for clearing, and each is cleared once its entry leaves the composition. Owned here
     * rather than by the composition because the wallet shell can leave while the activity is being
     * destroyed (a recreation keeps stores it did not clear), and a lock must never hand a flow's
     * state to the next session.
     */
    val entryStores = ViewModelStoreProvider(parentStore = null)

    private val sessionEnd =
        store.session.onEnd {
            tab = Tab.HOME
            closeFlows()
            entryStores.clearAllKeys()
        }

    init {
        viewModelScope.launch {
            for (event in store.events) {
                when (event) {
                    is StoreEvent.Toast -> {
                        toastPositive = event.positive
                        toast = event.message
                    }

                    is StoreEvent.BiometricNotice -> {
                        biometricNotice = event.message
                    }
                }
            }
        }
    }

    /**
     * Pushes [key] over the current screen. Single-top: when [key] is already on the stack, the
     * screens above it close instead, since Navigation 3 refuses two entries with one key.
     */
    fun push(key: WalletKey) {
        val at = stack.indexOf(key)
        if (at >= 0) stack.removeRange(at + 1, stack.size) else stack.add(key)
    }

    /** Returns to the screen below the top one; the dock stays. */
    fun pop() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
    }

    /** A receipt's "View in Activity tab": every flow closes, whatever opened the journey. */
    fun showActivity() {
        tab = Tab.ACTIVITY
        closeFlows()
    }

    private fun closeFlows() {
        stack.removeRange(1, stack.size)
    }

    /** Hides the current toast. */
    fun dismissToast() {
        toast = null
    }

    override fun onCleared() {
        sessionEnd.close()
        entryStores.clearAllKeys()
    }
}
