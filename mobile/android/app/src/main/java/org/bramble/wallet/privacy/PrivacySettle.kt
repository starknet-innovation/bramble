package org.bramble.wallet.privacy

import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyRegistration
import org.bramble.wallet.WalletStore
import org.bramble.wallet.refreshBalances

private const val SETTLE_TICK_MS = 3_000L
private const val SETTLE_WINDOW_MS = 120_000L
private val SETTLE_BURST_MS = listOf(500L, 1_500L)

/**
 * When [settlePrivacy]'s read number [index] (from 0) is due, as the extension's settle poll
 * schedules it: the burst (`SETTLE_BURST_DELAYS_MS`) from the write at [startMs], then 3 s after
 * the previous read finished at [nowMs]; null once two minutes from the write have passed.
 */
internal fun privacySettleDue(
    index: Int,
    startMs: Long,
    nowMs: Long,
): Long? {
    val due = SETTLE_BURST_MS.getOrNull(index)?.let { startMs + it } ?: (nowMs + SETTLE_TICK_MS)
    return due.takeIf { it - startMs < SETTLE_WINDOW_MS }
}

/**
 * The extension's settle and pending-registration polls (`privacy-settle-poll.ts`,
 * `privacy-pending-poll.ts`) as one, twin of the iOS `WalletStore.settlePrivacy`: the privacy
 * indexer lags the chain, so after an accepted write the private balances are re-read on
 * [privacySettleDue], quietly (a failed read leaves the last reading), while the account is
 * unchanged. Going to the background locks the store, and a lock or an account or network change
 * resets [PrivacyModel], which cancels it.
 * [settled] ends it early (an activation once the read says registered).
 */
fun WalletStore.settlePrivacy(settled: (WalletStore.() -> Boolean)? = null) {
    privacy.settle?.cancel()
    val accountId = activeRecord?.id ?: return
    val start = SystemClock.elapsedRealtime()
    privacy.settle = appScope.launch { settleLoop(accountId, start, settled) }
}

private suspend fun WalletStore.settleLoop(
    accountId: String,
    start: Long,
    settled: (WalletStore.() -> Boolean)?,
) {
    var index = 0
    var due = privacySettleDue(index, start, SystemClock.elapsedRealtime())
    while (due != null) {
        delay((due - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        if (activeRecord?.id != accountId || refreshedAndSettled(settled)) break
        due = privacySettleDue(++index, start, SystemClock.elapsedRealtime())
    }
}

/**
 * A private write of [accountId] was accepted: the settle poll, a re-read and, with [balances], the
 * public balances, only while it is still the active account, twin of the iOS
 * `WalletStore.privateWriteLanded`. A write that lands after an account switch (a confirmed spend
 * outlives its screen) leaves the new account alone.
 */
suspend fun WalletStore.privateWriteLanded(
    accountId: String,
    balances: Boolean = true,
    settled: (WalletStore.() -> Boolean)? = null,
) {
    if (activeRecord?.id != accountId) return
    // Start the poll first: a screen that leaves cancels this callback at its next suspension.
    settlePrivacy(settled)
    refreshPrivacy()
    if (balances) refreshBalances()
}

/** Whether the last read says this account is registered (ends an activation's settle). */
val WalletStore.privacyRegistered: Boolean
    get() = privacy.reading.value == PrivacyReading.Settled(PrivacyRegistration.REGISTERED)

/**
 * "Unlock anyway": clears the active account's paused private write (the core's maturity journal)
 * and says whether there was one; null while locked. Call only after the person read the risk;
 * throws the core's refusal (a live proof or send, a Ledger account).
 */
suspend fun WalletStore.unlockPendingPrivateWrite(): Boolean? {
    val account = activeRecord ?: return null
    val core = walletCore
    return withContext(Dispatchers.Default) { core.unlockStrk20PendingWrite(account.id) }
}

private suspend fun WalletStore.refreshedAndSettled(settled: (WalletStore.() -> Boolean)?): Boolean {
    refreshPrivacy(quiet = true)
    return settled?.invoke(this) == true
}
