package org.bramble.wallet.staking

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.bramble.core.StakingAction
import org.bramble.core.StakingRowView
import org.bramble.wallet.WalletStore
import org.bramble.wallet.makeStakingAction
import org.bramble.wallet.makeStakingModel

/**
 * The staking journey ([StakingModel]: the lists, the open validator, the typed amounts; and the
 * open [action]), held in its Navigation 3 entry's ViewModelStore so a configuration change keeps
 * it and a Confirm already running still reaches its outcome. Never a secret: validators, amounts
 * and reviews are public, and the core signs by account id. Cleared on pop and on lock
 * (`AppViewModel.entryStores`), which cancels the action's work and its plan; null [model] while
 * locked. Main-thread only.
 */
class StakingViewModel(
    private val store: WalletStore,
) : ViewModel() {
    /** The staking screen's model, made once for the entry. */
    val model: StakingModel? = store.makeStakingModel()

    /** The action whose review or outcome is on screen, or null for the lists. */
    var action by mutableStateOf<StakingActionModel?>(null)
        private set

    // The open action's work: closing the action cancels it, as leaving its screen always did.
    private var actionJob: Job? = null

    init {
        model?.let { viewModelScope.launch { it.load() } }
    }

    /** Opens [kind] on [row]'s pool with the [amount] typed, and prepares its review. */
    fun start(
        kind: StakingAction,
        row: StakingRowView,
        amount: String?,
    ) {
        val current = model ?: return
        // A new action's form starts empty when the pools come back, as the screen it replaced did.
        current.amounts.clear()
        action = store.makeStakingAction(kind, row, amount, current)
        actionJob = SupervisorJob(viewModelScope.coroutineContext[Job])
        actOn { prepare() }
    }

    /** Runs [step] on the open action, in work [closeAction] cancels; nothing when none is open. */
    fun actOn(step: suspend StakingActionModel.() -> Unit) {
        val current = action ?: return
        val job = actionJob ?: return
        viewModelScope.launch(job) { current.step() }
    }

    /** Leaves the action, cancelling an unsigned plan, and reads the pools and "Your stakes" again. */
    fun closeAction() {
        actionJob?.cancel()
        actionJob = null
        action?.close()
        action = null
        val current = model ?: return
        viewModelScope.launch {
            current.validator?.let { current.open(it.staker, it.name) }
            current.loadPositions()
        }
    }

    override fun onCleared() {
        action?.close()
    }
}
