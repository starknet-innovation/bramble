package org.bramble.wallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch

/**
 * App-level UI state, scoped to the activity: the dock tab, the toast, and Unlock's biometric
 * notice. [WalletStore] stays the bridge to the core and never sees this class; what its actions
 * want shown arrives through [WalletStore.events], which buffers while no activity is collecting,
 * so a toast raised during recreation is shown by the next one. Main-thread only.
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

    private val sessionEnd = store.session.onEnd { tab = Tab.HOME }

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

    /** Hides the current toast. */
    fun dismissToast() {
        toast = null
    }

    override fun onCleared() {
        sessionEnd.close()
    }
}
