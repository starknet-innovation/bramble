package org.bramble.wallet

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.bramble.core.FeatureFlagSnapshot
import org.bramble.core.FeatureFlagsInterface
import org.bramble.core.HttpOutcome
import org.bramble.core.NetworkId
import org.bramble.wallet.portfolio.PortfolioTransport

/**
 * Remote feature flags (wallet-core A16), port of the iOS `FeatureFlagStore`: the core's
 * `FeatureFlags` over the wallet data directory, published per network for the screens that hide
 * a journey's entry.
 *
 * The core verifies the signed document and owns every rule: the bundled defaults, the throttle,
 * expiry and kills. This only moves the one GET the core describes through the bounded transport
 * (HTTPS only, no redirects, no cookies) and reads the snapshot back. Before any fetch, and after
 * a refused or failed one, the snapshot is the core's bundled defaults. Main-thread only: `clock`
 * is wall-clock epoch milliseconds (the portfolio's clock in the app), and the foreground refresh
 * loop runs in `scope`.
 */
class FeatureFlagStore(
    private val flags: FeatureFlagsInterface,
    private val transport: PortfolioTransport,
    private val clock: () -> Double,
    private val scope: CoroutineScope,
) {
    private val _snapshots = MutableStateFlow(read())

    /** The core's last snapshot for each network. */
    val snapshots: StateFlow<Map<NetworkId, FeatureFlagSnapshot>> = _snapshots.asStateFlow()

    private var ticker: Job? = null

    /** Whether [flag] is on for [network], as the core's last [snapshots] say (a screen passes those it collected). */
    fun enabled(
        flag: String,
        network: NetworkId,
        snapshots: Map<NetworkId, FeatureFlagSnapshot> = this.snapshots.value,
    ): Boolean = snapshots[network]?.flags?.get(flag) == true

    /** Entering the foreground: a forced refresh now and every 30 minutes until [background]. */
    fun foreground() {
        ticker?.cancel()
        ticker =
            scope.launch {
                while (isActive) {
                    refresh()
                    delay(REFRESH_MS)
                }
            }
    }

    /** Leaving the foreground: no refresh until the next [foreground]. */
    fun background() {
        ticker?.cancel()
        ticker = null
    }

    /**
     * One forced refresh. The core answers null while a request is outstanding or its state cannot
     * be read; then nothing is sent. The snapshot is re-read either way, so an expired document
     * falls back without a fetch. A fetch cancelled by [background] is answered as unanswered, so
     * the core does not hold it outstanding into the next foreground (as iOS, whose transport
     * returns unanswered on cancellation).
     */
    suspend fun refresh() {
        flags.refresh(clock(), true)?.let { request ->
            val outcome =
                try {
                    transport.perform(request)
                } catch (cancelled: CancellationException) {
                    flags.answer(HttpOutcome(0u, null, null, false), clock())
                    throw cancelled
                }
            flags.answer(outcome, clock())
        }
        _snapshots.value = read()
    }

    private fun read(): Map<NetworkId, FeatureFlagSnapshot> {
        val now = clock()
        return NetworkId.entries.associateWith { flags.snapshot(NetworkPreference.chainLabel(it), null, now) }
    }

    /** The flags the app reads, and the refresh interval. */
    companion object {
        /** The swap journey's kill switch (kill-only, bundled on). */
        const val SWAP = "swap.enabled"

        /** Between forced refreshes while the app is in the foreground. */
        private const val REFRESH_MS = 30 * 60 * 1000L
    }
}
