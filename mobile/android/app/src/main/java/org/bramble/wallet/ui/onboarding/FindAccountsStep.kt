package org.bramble.wallet.ui.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.bramble.core.AccountFamily
import org.bramble.core.CoreException
import org.bramble.core.InternalException
import org.bramble.core.RecoveryCandidate
import org.bramble.core.recoveryLimits
import org.bramble.wallet.RecoveryScanDriver
import org.bramble.wallet.RestoreInterrupted
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.CheckRow
import org.bramble.wallet.design.Disclosure
import org.bramble.wallet.design.IconButton
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.recoveryFailure
import org.bramble.wallet.restoreRecoveredAccounts
import org.bramble.wallet.ui.collectNetworkInfo

/** The three families in the extension's order, with their disclosure titles. */
private val FAMILIES =
    listOf(
        AccountFamily.OPEN_ZEPPELIN to "Bramble accounts",
        AccountFamily.ARGENT to "Ready accounts",
        AccountFamily.BRAAVOS to "Braavos accounts",
    )

private const val FIND_ACCOUNTS_LEDE = "Accounts with on-chain activity are selected automatically."

/**
 * `data-onboarding-step="recovery-accounts"` (`recovery-account-ui.ts`), twin of the iOS
 * `FindAccountsStep`: Bramble, Ready and Braavos accounts searched to the gap limit past the last
 * active index (the core derives and judges; [RecoveryScanDriver] only moves bytes), active ones
 * selected, an advanced manual index, and one atomic restore. The selection alone gates it, as
 * the extension's `refreshGate` since its Mainnet acknowledgement was deleted. No "Back to
 * passphrase": the vault is already sealed with recovery pending, so a lock or kill resumes here
 * (`Route.DISCOVERY`).
 */
@Composable
fun FindAccountsStep(
    store: WalletStore,
    done: () -> Unit,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    val driver = remember { RecoveryScanDriver(store.walletCore, store.recoveryTransport) }
    var result by remember { mutableStateOf<String?>(null) }
    var restoring by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { driver.run(scope, store.networkInfo) }
    DisposableEffect(Unit) { onDispose { driver.cancel() } }

    OnboardingStep(
        back = null,
        heading =
            StepHeading(
                icon = BrambleIconName.SEARCH,
                title = "Find your accounts",
                lede = FIND_ACCOUNTS_LEDE,
            ),
        content = {
            Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
                RecoveryScanFields(store, driver)
                StatusLine(result)
            }
        },
        cta = {
            PillButton(
                "Restore selected accounts",
                busy = restoring,
                enabled = driver.selected.isNotEmpty() && !driver.scanning && !driver.finding,
            ) {
                restoring = true
                result = "Restoring the selected accounts into your encrypted vault…"
                // The vault write runs off-main. Resume its store updates and navigation on Main,
                // including when instrumentation replaces the composition dispatcher.
                scope.launch(Dispatchers.Main) {
                    try {
                        restoreSelected(store, driver, done) { message ->
                            result = message
                            store.showToast(message)
                        }
                    } finally {
                        restoring = false
                    }
                }
            }
        },
    )
}

/**
 * Restores the checked rows, then [done]. A refusal from the core runs [failed] with it in the
 * reader's words ([recoveryFailure]); a Rust panic or an interrupted write ([RestoreInterrupted])
 * with the fixed line. Cancellation propagates.
 */
private suspend fun restoreSelected(
    store: WalletStore,
    driver: RecoveryScanDriver,
    done: () -> Unit,
    failed: (String) -> Unit,
) {
    try {
        val count =
            driver.restore(
                store.networkInfo,
            ) { network, picks -> store.restoreRecoveredAccounts(picks, network) }
        store.showNotice(restoredNotice(count))
        done()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (refused: CoreException) {
        failed(recoveryFailure(refused, RECOVERY_FAILED))
    } catch (ignored: InternalException) {
        failed(RECOVERY_FAILED)
    } catch (ignored: RestoreInterrupted) {
        failed(RECOVERY_FAILED)
    }
}

/** The write's fallback line, first run's and "Find my other accounts"' alike. */
internal const val RECOVERY_FAILED = "Account recovery failed"

/** The toast after a write: "1 account restored", "3 accounts restored". */
internal fun restoredNotice(count: Int): String = "$count account${if (count == 1) "" else "s"} restored"

/**
 * The scan fields first run and "Find my other accounts" share (`recovery-account-ui.ts`): the
 * status with its retry, the three family groups, the address finder, and the advanced manual
 * index.
 */
@Composable
internal fun RecoveryScanFields(
    store: WalletStore,
    driver: RecoveryScanDriver,
) {
    val scope = rememberCoroutineScope()
    ScanStatus(store, driver) { driver.run(scope, store.networkInfo) }
    FAMILIES.forEach { (family, title) -> FamilyDisclosure(store, driver, family, title) }
    // A restart clears the pasted text and its line (`addressFinder.reset()`).
    key(driver.generation) { AddressFinder(store, driver) }
    ManualIndex(store, driver)
}

/** The longest text the finder takes (the extension's `maxlength`). */
private const val ADDRESS_MAX_LENGTH = 200

/**
 * "Can't find it? Paste the account address" (`address-finder-view.ts`, `recovery-address-ui.ts`),
 * twin of the iOS `AddressFinder`: the core looks the address up and proves this wallet's phrase
 * controls it; a match joins its family's group, which opens. Addresses only: an explorer link
 * reads as not an address (the core has no export that reads one yet), so the field is labelled
 * "Account address".
 */
@Composable
private fun AddressFinder(
    store: WalletStore,
    driver: RecoveryScanDriver,
) {
    val skin = LocalSkin.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var pasted by remember { mutableStateOf("") }
    var line by remember { mutableStateOf<String?>(null) }

    fun find() {
        if (driver.scanning || driver.finding || driver.restoring) return
        line = null
        scope.launch { line = driver.find(pasted, store.networkInfo).ifEmpty { null } }
    }
    Disclosure("Can't find it? Paste the account address", open = open, onToggle = { open = !open }) {
        BrambleField(
            label = "Account address",
            placeholder = "0x…",
            value = pasted,
            onValueChange = { pasted = it.take(ADDRESS_MAX_LENGTH) },
            modifier = Modifier.fillMaxWidth(),
            kind = SecretKind.ADDRESS,
            onSubmit = ::find,
        )
        Text("On ${store.collectNetworkInfo().name}", color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        PillButton(
            "Find account",
            kind = PillKind.SECONDARY,
            busy = driver.finding,
            enabled = !driver.scanning && !driver.finding && !driver.restoring,
            onClick = ::find,
        )
        StatusLine(if (driver.finding) "Checking this account. This can take a few seconds." else line)
    }
}

/** The search status with its retry control, and which endpoint the search asks. */
@Composable
private fun ScanStatus(
    store: WalletStore,
    driver: RecoveryScanDriver,
    retry: () -> Unit,
) {
    val skin = LocalSkin.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.weight(1f),
        ) { StatusLine(driver.status, if (driver.failed) StatusTone.DANGER else StatusTone.MUTED) }
        IconButton(
            BrambleIconName.REFRESH,
            "Retry account search",
            tint = skin.muted,
            enabled = !driver.scanning && !driver.restoring,
            onClick = retry,
        )
    }
    Text(
        "The search asks ${store.collectNetworkInfo().name}’s RPC endpoint about each derived address.",
        color = skin.muted,
        style = textStyle(BrambleTypeScale.caption),
    )
}

/** One family's disclosure; it opens itself the first time it has a detected account. */
@Composable
private fun FamilyDisclosure(
    store: WalletStore,
    driver: RecoveryScanDriver,
    family: AccountFamily,
    title: String,
) {
    val rows = driver.candidates.filter { it.family == family }.sortedBy { it.accountIndex }
    val detected = rows.count { it.deployed || it.funded }
    val foundHere = driver.found.count { it.family == family }
    var open by remember { mutableStateOf(false) }
    var autoOpened by remember { mutableStateOf(false) }
    LaunchedEffect(detected) {
        if (detected > 0 && !autoOpened) {
            autoOpened = true
            open = true
        }
    }
    // A row found by its pasted address opens its group, as the extension's `addFound` does.
    LaunchedEffect(foundHere) { if (foundHere > 0) open = true }
    Disclosure(
        title,
        open = open,
        onToggle = { open = !open },
        detail = if (detected == 0) null else "$detected ${if (detected == 1) "account" else "accounts"} detected",
    ) {
        rows.forEach { candidate -> CandidateRow(store, driver, candidate) }
    }
}

/** `.select-row`: checkbox, "Account <index>" title, the 6…4 address in mono, and the core's hint. */
@Composable
private fun CandidateRow(
    store: WalletStore,
    driver: RecoveryScanDriver,
    candidate: RecoveryCandidate,
) {
    val skin = LocalSkin.current
    CheckRow(
        candidate.title,
        checked = candidate.key in driver.selected,
        enabled = candidate.selectable,
        onCheckedChange = {
            if (!driver.toggle(candidate)) {
                store.showToast(
                    "Choose at most ${recoveryLimits().maxSelections} accounts. Uncheck one to add another.",
                )
            }
        },
    ) {
        Text(candidate.shortAddress, color = skin.muted, style = textStyle(BrambleTypeScale.caption, mono = true))
        Text(candidate.hint, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        candidate.note?.let { Text(it, color = skin.danger, style = textStyle(BrambleTypeScale.caption)) }
    }
}

/** "Advanced manual index": probes one index across every family. */
@Composable
private fun ManualIndex(
    store: WalletStore,
    driver: RecoveryScanDriver,
) {
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    var manual by remember { mutableStateOf("") }
    Disclosure("Advanced manual index", open = open, onToggle = { open = !open }) {
        BrambleField(
            label = "Account index",
            placeholder = "0",
            value = manual,
            onValueChange = { manual = it.filter(Char::isDigit) },
            modifier = Modifier.fillMaxWidth(),
            kind = SecretKind.AMOUNT,
        )
        PillButton(
            "Check this index",
            kind = PillKind.SECONDARY,
            enabled = !driver.scanning && !driver.restoring,
        ) {
            val index = manual.toUIntOrNull()
            if (index == null || index > recoveryLimits().maxIndex) {
                store.showToast("Enter a valid non-negative account index")
            } else {
                driver.run(scope, store.networkInfo, index)
            }
        }
    }
}
