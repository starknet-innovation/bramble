package org.bramble.wallet

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.bramble.core.AccountRecord
import org.bramble.core.NetworkInfo
import org.bramble.core.ReadOnlyReason
import org.bramble.core.Signability
import org.bramble.wallet.coordination.ChainPost
import org.bramble.wallet.coordination.readSignability
import org.bramble.wallet.send.RecoveryFlowModel
import org.bramble.wallet.ui.wallet.recoveryStep

// Home's read-only flag and the second-factor recovery it offers (audit A14) on [WalletStore], twin
// of the iOS `WalletStore+Recovery.swift`. The verdict is advisory, as the extension's: it greys
// Send and Swap and shows the flag; the send plan keeps its own fail-closed checks. Main-thread only.

/** Send and Swap are greyed while [verdict] (the active account's [WalletStore.signability]) is read-only. */
fun readOnly(verdict: Signability?): Boolean = verdict?.readOnly == true

/** Shield too, except for an undeployed Braavos account, which can still reach its deploy step. */
fun shieldReadOnly(verdict: Signability?): Boolean = readOnly(verdict) && verdict?.reason != ReadOnlyReason.UNDEPLOYED

/**
 * Re-reads the verdict for [account] through the store's chain transport (bounded to the app's
 * 64 KiB reply limit). A failed read clears the flag; one that lands after a lock or an account
 * switch is dropped.
 */
internal suspend fun WalletStore.refreshSignability(
    account: AccountRecord,
    network: NetworkInfo,
    ticket: Long,
) {
    val transport = rpc.transport
    val post = ChainPost { url, body, _ -> transport.post(url, body, false) }
    val verdict = withContext(Dispatchers.IO) { readSignability(walletCore, account.id, network, post) }
    if (session.isCurrent(ticket) && activeRecord?.id == account.id) mutableSignability.value = verdict
}

/**
 * The flag's recovery action for the active account, at the step the latest verdict names; null
 * when the flag offers none (a Ledger account, or no recoverable restriction). The app scope runs
 * the confirmation's expiry. Its plans are tracked like a send's, so a lock closes them.
 */
fun WalletStore.makeRecoveryModel(): RecoveryFlowModel? {
    val account = activeRecord
    val step = account?.let { recoveryStep(signability.value, it.ledger) }
    return if (account == null || step == null) {
        null
    } else {
        RecoveryFlowModel(walletCore, networkInfo, account, step, appScope, rpc.transport, track = { plans += it })
    }
}
