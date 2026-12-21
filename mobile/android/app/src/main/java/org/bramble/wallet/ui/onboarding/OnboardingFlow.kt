package org.bramble.wallet.ui.onboarding

import androidx.compose.animation.ContentTransform
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntOffset
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.ui.NavDisplay
import kotlinx.coroutines.launch
import org.bramble.wallet.WalletStore
import org.bramble.wallet.confirmBackup
import org.bramble.wallet.create
import org.bramble.wallet.createLedgerWallet
import org.bramble.wallet.design.BrambleCopy
import org.bramble.wallet.design.BrambleMotion
import org.bramble.wallet.design.brambleTween
import org.bramble.wallet.finishOnboarding
import org.bramble.wallet.importWallet
import org.bramble.wallet.revealPendingBackup
import org.bramble.wallet.ui.ledger.LedgerOnboardingStep

/** The navigation and side effects each step triggers; built by [OnboardingFlow] over its state. */
private data class StepActions(
    val flow: OnboardingViewModel,
    val phraseEntered: (String) -> Unit,
    val passphraseAccepted: suspend (String) -> Unit,
    /** Runs [body] in the flow's scope; a failure is shown as the store's error toast. */
    val launch: (suspend () -> Unit) -> Unit,
)

/**
 * First-run flow, step for step with the iOS `OnboardingFlow` (and so the extension wizard):
 *
 *   create: welcome → passphrase → review account → save phrase → confirm backup → all set
 *   import: welcome → method → recovery phrase → passphrase → find your accounts → all set
 *   Ledger: welcome → method → connect and pick → passphrase → all set
 *
 * The steps are Navigation 3 entries over [OnboardingViewModel.stack], one per route, so a
 * configuration change keeps the step; the system back gesture pops them. The vault is written
 * when the passphrase is accepted; after that the stack is replaced, so neither the back control
 * nor the system back gesture returns past it. An imported vault stays recovery pending until
 * discovery restores its accounts, so unlocking one resumes at "Find your accounts"
 * ([resumingDiscovery], `Route.DISCOVERY`). Likewise a created vault stays backup pending until
 * Confirm backup succeeds, so unlocking one resumes at Save phrase ([resumingBackup],
 * `Route.BACKUP`), after a passphrase check when the unlock did not already reveal the words.
 *
 * Secrets stay in the composition, never in the view model, so a recreation drops them. Each step
 * then shows its fields empty, and a passphrase step that would import a phrase no longer held goes
 * back to the recovery phrase step to collect it again. Steps slide and fade on the out ease over
 * `drawerMs`; Compose scales that by the system animator setting, so it is a cut when animations
 * are off.
 */
@Composable
fun OnboardingFlow(
    store: WalletStore,
    resumingDiscovery: Boolean = false,
    resumingBackup: Boolean = false,
) {
    val scope = rememberCoroutineScope()
    val first =
        when {
            resumingDiscovery -> OnboardingKey.FindAccounts
            resumingBackup -> OnboardingKey.SavePhrase
            else -> OnboardingKey.Welcome
        }
    val flow = viewModel(key = "onboarding:$first") { OnboardingViewModel(store, first) }
    // Typed on the recovery step, handed to the core at the passphrase step, then cleared.
    var importedPhrase by remember { mutableStateOf("") }
    // A fresh composition (a recreation) holds no phrase: collect it again rather than import none.
    LaunchedEffect(flow) {
        if (flow.path == OnboardingPath.RECOVER && importedPhrase.isEmpty()) flow.stack.remove(OnboardingKey.Passphrase)
    }

    val actions =
        StepActions(
            flow = flow,
            phraseEntered = { importedPhrase = it },
            passphraseAccepted = { passphrase ->
                val path = flow.path
                if (path == OnboardingPath.LEDGER) {
                    store.createLedgerWallet(passphrase, flow.ledgerRequests)
                } else {
                    writeVault(store, path, passphrase, importedPhrase) { importedPhrase = "" }
                }
                flow.replace(stepAfterVault(path))
            },
            launch = { body -> scope.launch { runCatching { body() }.onFailure(store::showError) } },
        )

    Box(Modifier.fillMaxSize()) {
        OnboardingBackdrop()
        OnboardingCard {
            NavDisplay(
                backStack = flow.stack,
                onBack = flow::pop,
                transitionSpec = { slide(forward = true) },
                popTransitionSpec = { slide(forward = false) },
                predictivePopTransitionSpec = { slide(forward = false) },
            ) { step ->
                NavEntry(step) {
                    StepContent(step, store, actions) {
                        scope.launch { runCatching { store.finishOnboarding() } }
                    }
                }
            }
        }
    }
}

/** The step change: the new step slides in from the end ([forward]) or the start, with a fade. */
private fun slide(forward: Boolean): ContentTransform {
    val spec = brambleTween<IntOffset>(BrambleMotion.drawerMs)
    val fade = brambleTween<Float>(BrambleMotion.drawerMs)
    val sign = if (forward) 1 else -1
    return slideInHorizontally(spec) { sign * it } + fadeIn(fade) togetherWith
        slideOutHorizontally(spec) { -sign * it } + fadeOut(fade)
}

/**
 * Writes the vault at the passphrase step: a new wallet for [OnboardingPath.CREATE], otherwise an
 * import of [phrase], after which [consumed] clears the held phrase. A failure propagates before
 * [consumed] runs, so the phrase is kept for a retry.
 */
private suspend fun writeVault(
    store: WalletStore,
    path: OnboardingPath,
    passphrase: String,
    phrase: String,
    consumed: () -> Unit,
) {
    if (path == OnboardingPath.CREATE) {
        store.create(passphrase)
    } else {
        store.importWallet(phrase, passphrase)
        consumed()
    }
}

/** Where the flow goes once the vault is written; the stack is replaced so back cannot undo it. */
private fun stepAfterVault(path: OnboardingPath): OnboardingKey =
    when (path) {
        OnboardingPath.CREATE -> OnboardingKey.ReviewAccount
        OnboardingPath.RECOVER -> OnboardingKey.FindAccounts
        OnboardingPath.LEDGER -> OnboardingKey.Complete
    }

/** One step of [OnboardingFlow]; [finish] leaves onboarding from the last step. */
@Composable
private fun StepContent(
    step: OnboardingKey,
    store: WalletStore,
    actions: StepActions,
    finish: () -> Unit,
) {
    val flow = actions.flow
    when (step) {
        OnboardingKey.Welcome -> {
            WelcomeStep(
                create = {
                    flow.path = OnboardingPath.CREATE
                    flow.push(OnboardingKey.Passphrase)
                },
                recover = {
                    flow.path = OnboardingPath.RECOVER
                    flow.push(OnboardingKey.ImportMethod)
                },
            )
        }

        OnboardingKey.ImportMethod, OnboardingKey.RecoveryPhrase, OnboardingKey.Ledger -> {
            ImportStep(step, store, actions)
        }

        OnboardingKey.Passphrase -> {
            PassphraseStep(store, flow.path, back = flow::pop, submit = actions.passphraseAccepted)
        }

        OnboardingKey.ReviewAccount -> {
            ReviewAccountStep(store) { flow.replace(OnboardingKey.SavePhrase) }
        }

        OnboardingKey.FindAccounts -> {
            FindAccountsStep(store) { flow.replace(OnboardingKey.Complete) }
        }

        OnboardingKey.SavePhrase -> {
            // A resumed backup whose words are not in memory checks the passphrase first.
            val words by store.pendingBackup.collectAsState()
            if (words.isEmpty()) {
                RevealBackupStep(store) { password -> store.revealPendingBackup(password) }
            } else {
                SavePhraseStep(words) { flow.push(OnboardingKey.ConfirmBackup) }
            }
        }

        OnboardingKey.ConfirmBackup -> {
            ConfirmBackupStep(store.pendingBackup.collectAsState().value, back = flow::pop) {
                actions.launch {
                    store.confirmBackup()
                    flow.replace(OnboardingKey.Complete)
                }
            }
        }

        OnboardingKey.Complete -> {
            CompleteStep(finish)
        }
    }
}

/** The steps between "Add an existing wallet" and the passphrase: the method, a phrase or a Ledger. */
@Composable
private fun ImportStep(
    step: OnboardingKey,
    store: WalletStore,
    actions: StepActions,
) {
    val flow = actions.flow
    when (step) {
        OnboardingKey.ImportMethod -> {
            ImportMethodStep(
                back = flow::pop,
                recoveryPhrase = {
                    // Back from the Ledger choice leaves the path at LEDGER: reset it.
                    flow.path = OnboardingPath.RECOVER
                    flow.push(OnboardingKey.RecoveryPhrase)
                },
                ledger = {
                    flow.path = OnboardingPath.LEDGER
                    flow.push(OnboardingKey.Ledger)
                },
            )
        }

        OnboardingKey.Ledger -> {
            LedgerOnboardingStep(store, back = flow::pop) { requests ->
                flow.ledgerRequests = requests
                flow.push(OnboardingKey.Passphrase)
            }
        }

        OnboardingKey.RecoveryPhrase -> {
            RecoveryPhraseStep(
                back = flow::pop,
                onPaste = { store.showNotice(BrambleCopy.clipboardCleared) },
            ) { phrase ->
                actions.phraseEntered(phrase)
                flow.push(OnboardingKey.Passphrase)
            }
        }

        else -> {
            // Every other step is StepContent's.
        }
    }
}
