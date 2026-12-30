package org.bramble.wallet.privacy

import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyFailure
import org.bramble.core.PrivacyReadPlan
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyState
import org.bramble.core.PrivacyStep
import org.bramble.core.TokenPreferences
import org.bramble.core.WalletCore
import org.bramble.core.privacyConfigured

/**
 * The selected account's private-balance reading, mirroring the iOS `PrivacyModel`: public
 * results only (registration, per-token totals, pool fee). Kotlin never derives or reads the
 * viewing key, but it crosses FFI once per discovery request inside the opaque `Post` body, which
 * [PrivacyDriver] sends and then zeroes (docs/privacy.md §1.1, §5: the owner-approved
 * exemption). Nothing is persisted. [reset] runs on lock, account switch and network switch, a read
 * that finishes after a reset is dropped, and the core ignores a reading from another network.
 */
class PrivacyModel {
    /** The running settle poll (`settlePrivacy`); [reset] (lock, account or network change) cancels it. */
    internal var settle: Job? = null

    private val _reading = MutableStateFlow<PrivacyReading>(PrivacyReading.Idle)

    /** The reading's phase for the UI (idle, loading, settled, failed, or unconfigured). */
    val reading: StateFlow<PrivacyReading> = _reading.asStateFlow()

    private val _state = MutableStateFlow<PrivacyState?>(null)

    /** The settled public state (registration, per-token totals, pool fee); null until settled. */
    val state: StateFlow<PrivacyState?> = _state.asStateFlow()
    private var generation = 0
    private var plan: PrivacyReadPlan? = null
    private var scope: Pair<org.bramble.core.NetworkId, String>? = null

    /** Forgets the reading unless it belongs to this network and account. */
    fun retain(
        network: org.bramble.core.NetworkId,
        accountId: String?,
    ) {
        if (accountId == null || scope != Pair(network, accountId)) reset()
    }

    /** Stops the settle poll, closes any running plan and drops the reading; a read in flight is discarded. */
    fun reset() {
        settle?.cancel()
        settle = null
        clear()
    }

    private fun clear() {
        cancelRead()
        _reading.value = PrivacyReading.Idle
        _state.value = null
        scope = null
    }

    private fun cancelRead() {
        plan?.cancel()
        plan = null
        generation += 1
    }

    /**
     * Reads one account record's private balances; an unrouted network settles as `Unconfigured`.
     * The read covers [preferences]' tracked tokens and the curated untracked ones, and tracks a
     * curated token held privately (`trackPrivatelyHeldTokens`). True when it finished, so the
     * caller saves the preferences. [prepare] opens another account's plan instead (a shared
     * account's, `prepareMultisigPrivacyRead`); a throw reads as a failed read.
     */
    suspend fun refresh(
        core: WalletCore,
        network: NetworkInfo,
        accountId: String,
        preferences: TokenPreferences,
        quiet: Boolean = false,
        prepare: (() -> PrivacyReadPlan)? = null,
    ): Boolean {
        // A quiet re-read (the settle poll) keeps the reading on screen and applies only a success,
        // as the extension's settle poll does. It skips while an ordinary read is loading, which
        // it would otherwise discard and leave the reading at Loading.
        if (quiet && reading.value == PrivacyReading.Loading) return false
        if (quiet) cancelRead() else clear()
        val scope = generation
        this.scope = Pair(network.network, accountId)
        val configured = privacyConfigured(network.network)
        val prepared =
            if (configured) {
                runCatching { prepare?.invoke() ?: core.preparePrivacyRead(accountId, preferences) }.getOrNull()
            } else {
                null
            }
        var finished = false
        when {
            !configured -> _reading.value = PrivacyReading.Unconfigured
            prepared == null -> if (!quiet) _reading.value = PrivacyReading.Failed
            else -> finished = read(prepared, network, scope, quiet)
        }
        return finished
    }

    /**
     * Runs the core's read plan; a result that lands after [ticket] ends is dropped. True when this
     * read finished and was kept.
     */
    private suspend fun read(
        prepared: PrivacyReadPlan,
        network: NetworkInfo,
        ticket: Int,
        quiet: Boolean,
    ): Boolean {
        plan = prepared
        if (!quiet) _reading.value = PrivacyReading.Loading
        val step = runCatching { PrivacyDriver(prepared, network).run() }.getOrNull()
        val current = ticket == generation
        if (current) {
            plan = null
            settle(step, quiet)
        }
        return current && step is PrivacyStep.Finished
    }

    private fun settle(
        step: PrivacyStep?,
        quiet: Boolean,
    ) {
        if (step is PrivacyStep.Finished) {
            _state.value = step.state
            _reading.value = PrivacyReading.Settled(step.state.registration)
        } else if ((step as? PrivacyStep.Failed)?.failure == PrivacyFailure.OTHER_WALLET) {
            // Another wallet registered the account: a final answer, recorded even on a quiet read.
            _state.value = null
            _reading.value = PrivacyReading.OtherWallet
        } else if (!quiet) {
            _reading.value = PrivacyReading.Failed
        }
    }
}
