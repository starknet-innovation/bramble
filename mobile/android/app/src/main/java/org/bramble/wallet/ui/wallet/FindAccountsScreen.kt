package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.bramble.core.CoreException
import org.bramble.core.InternalException
import org.bramble.wallet.RecoveryScanDriver
import org.bramble.wallet.RestoreInterrupted
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.importOwnAccounts
import org.bramble.wallet.recoveryFailure
import org.bramble.wallet.ui.collectNetworkInfo
import org.bramble.wallet.ui.onboarding.RECOVERY_FAILED
import org.bramble.wallet.ui.onboarding.RecoveryScanFields
import org.bramble.wallet.ui.onboarding.restoredNotice

/**
 * "Find my other accounts" (`find-accounts-ui.ts`), twin of iOS `FindAccountsView`: rescans the
 * phrase this wallet already holds and adds the picks with `importOwnAccounts`. First run's scan
 * fields, unchanged; rows already in the wallet are listed but cannot be picked. Opening, leaving
 * and a network switch each drop the core's scan, so no row or pick outlives the screen or its
 * network (leaving the foreground locks, which disposes the screen). Offered only when
 * [org.bramble.wallet.canFindOwnAccounts] holds.
 */
@Composable
fun FindAccountsScreen(
    store: WalletStore,
    back: () -> Unit,
    added: () -> Unit,
) {
    val skin = LocalSkin.current
    var driver by remember { mutableStateOf<RecoveryScanDriver?>(null) }
    var result by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun search() {
        val replaced = driver?.cancel()
        result = null
        val next = RecoveryScanDriver(store.walletCore, store.recoveryTransport)
        driver = next
        next.run(scope, store.networkInfo, after = replaced)
    }

    DisposableEffect(Unit) {
        store.walletCore.recoveryScanReset()
        onDispose {
            driver?.cancel()
            store.walletCore.recoveryScanReset()
        }
    }
    // A network switch restarts an open search on the new network.
    val network by store.network.collectAsState()
    LaunchedEffect(network) { if (driver != null) search() }

    // The groups can list dozens of rows; the screen scrolls in its host's bounded height, as iOS's does.
    Column(
        Modifier.verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.md),
    ) {
        FlowHeader(
            "Find my other accounts",
            subtitle = "Search this wallet's accounts on ${store.collectNetworkInfo().name}",
            back = back,
        )
        Text(
            "Only accounts derived from this wallet's own phrase are searched.",
            color = skin.muted,
            style = textStyle(BrambleTypeScale.caption),
        )
        val current = driver
        if (current == null) {
            PillButton("Search for accounts", icon = BrambleIconName.SEARCH, onClick = ::search)
        } else {
            // A new search is a new driver: the fields' own state (open groups, index) resets too.
            key(current) { RecoveryScanFields(store, current) }
            PillButton(
                "Add selected accounts",
                busy = adding,
                enabled = current.selected.isNotEmpty() && !current.scanning && !current.finding && !adding,
            ) {
                adding = true
                result = null
                // The store's scope: leaving mid-write must not skip the reload and toast after the
                // core has added the accounts.
                store.appScope.launch(Dispatchers.Main) {
                    try {
                        val failure = addSelected(store, current)
                        if (failure == null) {
                            added()
                        } else {
                            result = failure
                            store.showToast(failure)
                        }
                    } finally {
                        adding = false
                    }
                }
            }
        }
        StatusLine(result, StatusTone.DANGER)
    }
}

/** Adds the checked rows; null on success, else the line to show. Cancellation propagates. */
private suspend fun addSelected(
    store: WalletStore,
    driver: RecoveryScanDriver,
): String? =
    try {
        val count = driver.restore(store.networkInfo) { network, picks -> store.importOwnAccounts(network, picks) }
        store.showNotice(restoredNotice(count))
        null
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (refused: CoreException) {
        recoveryFailure(refused, RECOVERY_FAILED)
    } catch (ignored: InternalException) {
        RECOVERY_FAILED
    } catch (ignored: RestoreInterrupted) {
        RECOVERY_FAILED
    }
