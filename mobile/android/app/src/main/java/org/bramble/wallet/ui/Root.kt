package org.bramble.wallet.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Dp
import kotlinx.coroutines.delay
import org.bramble.wallet.AppViewModel
import org.bramble.wallet.Route
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleMotion
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.LocalToastAnchor
import org.bramble.wallet.design.Toast
import org.bramble.wallet.design.brambleTween
import org.bramble.wallet.design.errorHaptic
import org.bramble.wallet.design.swipeToDismiss
import org.bramble.wallet.design.toastLifetimeMs
import org.bramble.wallet.ui.ledger.LedgerSignSheet
import org.bramble.wallet.ui.onboarding.OnboardingFlow
import org.bramble.wallet.ui.wallet.WalletShell

/**
 * Route switch and toast host, as the iOS `RootView`. Routes cut rather than cross-fade, so a
 * locked session's screens leave the composition (and their state) immediately. A lock during
 * onboarding before any vault exists keeps the route, so the flow is keyed on
 * [WalletStore.onboardingGeneration], which disposes every typed secret, while the lock resets the
 * flow's stack to welcome (`OnboardingViewModel`).
 * [app] holds the dock tab, the toast and Unlock's biometric notice.
 */
@Composable
fun Root(
    store: WalletStore,
    app: AppViewModel,
) {
    val anchor = remember { mutableStateOf<Float?>(null) }
    var height by remember { mutableIntStateOf(0) }
    Box(
        Modifier
            .fillMaxSize()
            .background(LocalSkin.current.bg)
            .onGloballyPositioned { height = it.size.height },
    ) {
        CompositionLocalProvider(LocalToastAnchor provides anchor) { RouteContent(store, app) }
        val above = anchor.value?.let { top -> with(LocalDensity.current) { (height - top).toDp() } }
        ToastHost(app, Modifier.align(Alignment.BottomCenter), above)
        // Every Ledger signature, from any flow, asks through this one sheet.
        LedgerSignSheet(store)
    }
}

@Composable
private fun RouteContent(
    store: WalletStore,
    app: AppViewModel,
) {
    Box(Modifier.fillMaxSize()) {
        val route by store.route.collectAsState()
        val generation by store.onboardingGeneration.collectAsState()
        when (route) {
            // Keyed so a lock before the vault exists disposes the flow and its typed secrets.
            Route.ONBOARDING -> key(generation) { OnboardingFlow(store) }

            Route.LOCKED -> UnlockScreen(store, app.biometricNotice)

            // An imported vault still recovery pending resumes at "Find your accounts".
            Route.DISCOVERY -> OnboardingFlow(store, resumingDiscovery = true)

            // A created vault whose backup is still owed resumes at Save phrase.
            Route.BACKUP -> OnboardingFlow(store, resumingBackup = true)

            Route.WALLET -> WalletShell(store, app)
        }
    }
}

@Composable
private fun ToastHost(
    app: AppViewModel,
    modifier: Modifier,
    aboveAnchor: Dp?,
) {
    val message = app.toast
    var shown by remember { mutableStateOf("") }
    var positive by remember { mutableStateOf(false) }
    if (message != null) {
        shown = message
        positive = app.toastPositive
    }
    val view = LocalView.current
    // As iOS: an error buzzes as it appears, and errors stay up longer than confirmations.
    LaunchedEffect(message) {
        if (message != null) {
            if (!positive) view.errorHaptic()
            delay(toastLifetimeMs(positive))
            app.dismissToast()
        }
    }
    AnimatedVisibility(
        visible = message != null,
        modifier =
            if (aboveAnchor != null) {
                // Stacked above the screen's foot action, which already sits above the keyboard.
                modifier.padding(start = BrambleSpace.md, end = BrambleSpace.md, bottom = aboveAnchor + BrambleSpace.md)
            } else {
                modifier
                    .navigationBarsPadding()
                    .imePadding()
                    .padding(start = BrambleSpace.md, end = BrambleSpace.md, bottom = BrambleLayout.toastBottom)
            },
        enter =
            slideInVertically(brambleTween(BrambleMotion.toastMs)) { it } + fadeIn(brambleTween(BrambleMotion.toastMs)),
        exit =
            slideOutVertically(brambleTween(BrambleMotion.toastMs)) { it } +
                fadeOut(brambleTween(BrambleMotion.toastMs)),
    ) {
        Toast(shown, positive, Modifier.swipeToDismiss(message) { app.dismissToast() })
    }
}
