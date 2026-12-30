package org.bramble.wallet.ui.onboarding

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.navigation3.runtime.NavKey
import org.bramble.core.LedgerAccountRequest
import org.bramble.wallet.WalletStore

/**
 * The onboarding flow's Navigation 3 keys. A key names a step only: never a phrase, a passphrase
 * or a typed backup word (T10). Nothing here is serialized.
 */
sealed interface OnboardingKey : NavKey {
    /** Create or add a wallet. */
    data object Welcome : OnboardingKey

    /** Recovery phrase or Ledger. */
    data object ImportMethod : OnboardingKey

    /** The recovery phrase grid. */
    data object RecoveryPhrase : OnboardingKey

    /** Connect a Ledger and pick its accounts. */
    data object Ledger : OnboardingKey

    /** Choose the passphrase; the vault is written here. */
    data object Passphrase : OnboardingKey

    /** The new wallet's first account. */
    data object ReviewAccount : OnboardingKey

    /** "Find your accounts" after an import. */
    data object FindAccounts : OnboardingKey

    /** The backup words; a passphrase check first when they are not in memory ([WalletStore.pendingBackup]). */
    data object SavePhrase : OnboardingKey

    /** Pick the words back. */
    data object ConfirmBackup : OnboardingKey

    /** All set. */
    data object Complete : OnboardingKey
}

/**
 * The onboarding back stack, the chosen [path] and the picked Ledger accounts (public keys only),
 * held in memory so a configuration change keeps the step. One instance per route, seeded with
 * [first]. Never holds a secret: the typed phrase and passphrases stay in the composition, so a
 * recreation drops them (see [OnboardingFlow] for the rule). Every lock resets it to [first]
 * synchronously ([org.bramble.wallet.SessionGuard.onEnd]), so a lock before the vault exists
 * restarts at welcome (T3). Main-thread only.
 */
class OnboardingViewModel(
    store: WalletStore,
    private val first: OnboardingKey,
) : ViewModel() {
    private val seedPath = if (first == OnboardingKey.FindAccounts) OnboardingPath.RECOVER else OnboardingPath.CREATE

    /** The steps, [first] at the root. */
    val stack = mutableStateListOf(first)

    /** The branch chosen at welcome or the import method. */
    var path by mutableStateOf(seedPath)

    /** The Ledger accounts picked on the connect step, created at the passphrase. */
    var ledgerRequests by mutableStateOf(emptyList<LedgerAccountRequest>())

    private val sessionEnd = store.session.onEnd(::reset)

    /** Pushes [key] over the current step. */
    fun push(key: OnboardingKey) {
        stack.add(key)
    }

    /** Back one step; the root stays. */
    fun pop() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
    }

    /** Makes [key] the only step, so back cannot return past it. */
    fun replace(key: OnboardingKey) {
        stack.clear()
        stack.add(key)
    }

    private fun reset() {
        replace(first)
        path = seedPath
        ledgerRequests = emptyList()
    }

    override fun onCleared() {
        sessionEnd.close()
    }
}
