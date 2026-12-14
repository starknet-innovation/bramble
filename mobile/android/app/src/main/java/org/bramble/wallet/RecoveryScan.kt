package org.bramble.wallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.bramble.core.AccountFamily
import org.bramble.core.CoreException
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.RecoveryCandidate
import org.bramble.core.RecoveryScanStep
import org.bramble.core.RecoverySelection
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.WalletCore
import org.bramble.core.recoveryLimits
import org.bramble.core.rpcChainIdRequest
import org.bramble.core.rpcVerifyChainId
import org.bramble.wallet.errors.friendlyError
import java.io.IOException
import java.net.URL

// "Find your accounts" over the core's sans-IO scan, twin of iOS RecoveryScanDriver.swift and
// RpcTransport.swift. The core derives every address and judges every answer; this layer moves
// bytes and keeps the user's picks.

/** Moves a batch of core-built JSON-RPC bodies. */
fun interface RpcTransport {
    /**
     * Posts every request to one endpoint that proved [network]'s chain and returns the replies
     * (in any order; the core matches them by id). Throws when no endpoint answers them all.
     */
    suspend fun send(
        requests: List<RpcRequest>,
        network: NetworkInfo,
    ): List<RpcResponse>
}

/**
 * The first bundled endpoint that proves the chain, then every body with at most four in flight,
 * each through [RpcClient.post] (HTTPS, bounded replies, never a write).
 */
class LiveRpcTransport : RpcTransport {
    override suspend fun send(
        requests: List<RpcRequest>,
        network: NetworkInfo,
    ): List<RpcResponse> =
        withContext(Dispatchers.IO) {
            val gate = Semaphore(MAX_IN_FLIGHT)
            // The loop fails over to the next proven endpoint as the iOS twin does; the last
            // endpoint's failure becomes the cause of the final error.
            var lastFailure: Throwable? = null
            val responses =
                network.rpcUrls.map(::URL).firstNotNullOfOrNull { url ->
                    if (proves(url, network)) {
                        attempt(url, requests, gate).onFailure { lastFailure = it }.getOrNull()
                    } else {
                        null
                    }
                }
            responses ?: throw IllegalStateException("no endpoint reachable", lastFailure)
        }

    /**
     * Every reply from [url], or the failure that ended this endpoint's attempt. A nested scope per
     * endpoint: one failed POST cancels only this endpoint's siblings and surfaces here.
     * Cancellation of the caller is rethrown, never swallowed.
     */
    private suspend fun attempt(
        url: URL,
        requests: List<RpcRequest>,
        gate: Semaphore,
    ): Result<List<RpcResponse>> =
        try {
            Result.success(postAll(url, requests, gate))
        } catch (cancelled: CancellationException) {
            currentCoroutineContext().ensureActive()
            Result.failure(cancelled)
        } catch (failed: IOException) {
            Result.failure(failed)
        } catch (failed: IllegalStateException) {
            Result.failure(failed)
        }

    /** True when [url] answers the chain-id probe with [network]'s chain; any failure is false. */
    private fun proves(
        url: URL,
        network: NetworkInfo,
    ): Boolean =
        runCatching { rpcVerifyChainId(RpcClient.post(url, rpcChainIdRequest(0u)), 0u, network.network) }
            .getOrDefault(false)

    /**
     * Posts every request to [url], at most [MAX_IN_FLIGHT] at once, each reply bounded by its
     * request. The first failure of a required read cancels the rest; an optional (advisory) read
     * that fails answers an empty body, which the core judges as no answer.
     */
    private suspend fun postAll(
        url: URL,
        requests: List<RpcRequest>,
        gate: Semaphore,
    ): List<RpcResponse> =
        coroutineScope {
            requests
                .map { request ->
                    async {
                        gate.withPermit { RpcResponse(request.id, postOne(url, request)) }
                    }
                }.awaitAll()
        }

    private fun postOne(
        url: URL,
        request: RpcRequest,
    ): String {
        val maxBytes = request.maxResponseBytes.coerceAtMost(Int.MAX_VALUE.toULong()).toInt()
        return try {
            RpcClient.post(url, request.body, maxBytes = maxBytes)
        } catch (failed: IOException) {
            if (request.optional) "" else throw failed
        } catch (failed: IllegalStateException) {
            if (request.optional) "" else throw failed
        }
    }
}

/** How many recovery reads one endpoint serves at once. */
private const val MAX_IN_FLIGHT = 4

/**
 * Runs "Find your accounts" for the UI: drives the core's scan steps through an [RpcTransport] and
 * keeps the candidates, the status line, and the person's picks (bounded by the core's
 * `maxSelections`). Main-thread state; the core derives every address and judges every reply, and
 * a [cancel] or restart drops any result still in flight.
 */
class RecoveryScanDriver(
    private val core: WalletCore,
    private val transport: RpcTransport,
) {
    /** The core's rows for the current scan, in its order. */
    var candidates by mutableStateOf(emptyList<RecoveryCandidate>())
        private set

    /** The core's progress line, or the paused message after a failure. */
    var status by mutableStateOf("Ready to search.")
        private set

    /** True once the core reports the automatic search finished. */
    var complete by mutableStateOf(false)
        private set

    /** True while a scan is running; a second scan is refused until it ends. */
    var scanning by mutableStateOf(false)
        private set

    /** True when the last scan stopped on a failure (network or core); retry resumes it. */
    var failed by mutableStateOf(false)
        private set

    /** Keys of the checked rows. */
    var selected by mutableStateOf(emptySet<String>())
        private set

    /** True while the picks are written ([restore]); the scan controls wait. */
    var restoring by mutableStateOf(false)
        private set

    /** The checked rows as the core's restore input (`WalletStore.restoreRecoveredAccounts`). */
    val selections: List<RecoverySelection>
        get() =
            candidates.filter { it.key in selected }.map {
                RecoverySelection(
                    it.family,
                    it.accountIndex,
                    if (it.family ==
                        AccountFamily.OPEN_ZEPPELIN
                    ) {
                        null
                    } else {
                        it.classHash
                    },
                    // The ladder the row was found on, so the core re-derives that account.
                    it.ladder,
                )
            }

    private var seen = emptySet<String>()
    private var generation = 0
    private val maxSelections = recoveryLimits().maxSelections.toInt()

    /** The scan the driver runs ([run]), so [cancel] can stop it and a new one can wait for it. */
    private var work: Job? = null

    /**
     * Runs a fresh search, or with [manual] checks one index, in [scope] as the driver's one job.
     * It starts only once the scan before it (this driver's, or [after], a replaced driver's) has
     * stopped, so two scans never share the core's scan state and its request ids.
     */
    fun run(
        scope: CoroutineScope,
        network: NetworkInfo,
        manual: UInt? = null,
        after: Job? = null,
    ) {
        val previous = work
        previous?.cancel()
        work =
            scope.launch {
                after?.join()
                previous?.join()
                if (manual == null) start(network) else scan(network, manual)
            }
    }

    /** Clears every row and pick, resets the core's scan, and runs the automatic search. */
    suspend fun start(network: NetworkInfo) {
        generation += 1
        candidates = emptyList()
        complete = false
        selected = emptySet()
        seen = emptySet()
        core.recoveryScanReset()
        status = "Searching every account type. This can take a minute or two."
        scan(network, null)
    }

    /**
     * Stops the running scan (the screen left, or the search is being replaced) and drops its rows
     * and picks; the person retries to search again. Returns the stopped scan, for a replacement to
     * wait on.
     */
    fun cancel(): Job? {
        generation += 1
        work?.cancel()
        scanning = false
        candidates = emptyList()
        selected = emptySet()
        seen = emptySet()
        complete = false
        failed = true
        status = PAUSED
        return work
    }

    /**
     * Writes the picks on [network] (the one they were found on) through [write]; returns how many
     * were added. Throws [RestoreInterrupted] while another write runs.
     */
    suspend fun restore(
        network: NetworkId,
        write: suspend (NetworkId, List<RecoverySelection>) -> Int,
    ): Int {
        if (restoring) throw RestoreInterrupted()
        restoring = true
        try {
            return write(network, selections)
        } finally {
            restoring = false
        }
    }

    /**
     * Continues the automatic search to completion, or checks one [manual] index. Any failure
     * pauses the scan with a retry message instead of throwing; a [cancel] meanwhile discards it.
     */
    suspend fun scan(
        network: NetworkInfo,
        manual: UInt?,
    ) {
        if (scanning) return
        scanning = true
        failed = false
        val active = generation
        try {
            runSteps(network, manual, active)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (ignored: Exception) {
            // By design any failure pauses the scan with fixed retry copy; its detail is not shown.
            if (active == generation) {
                failed = true
                status = PAUSED
            }
        } finally {
            if (active == generation) scanning = false
        }
    }

    /** Moves the core's steps until it needs no more reads; stops quietly once [active] is stale. */
    private suspend fun runSteps(
        network: NetworkInfo,
        manual: UInt?,
        active: Int,
    ) {
        // Checked before every core call: a stopped scan's replies must never be handed to the core,
        // whose reset scan reuses the same request ids.
        do {
            ensureLive(active)
            var step = withContext(Dispatchers.Default) { core.recoveryScanNext(network.network, manual) }
            while (step.requests.isNotEmpty()) {
                val responses = transport.send(step.requests, network)
                ensureLive(active)
                step = withContext(Dispatchers.Default) { core.recoveryScanSubmit(responses) }
            }
            ensureLive(active)
            apply(step)
        } while (manual == null && !complete)
    }

    /**
     * Throws unless a scan of generation [active] may still touch the core's scan state: a
     * cancellation as such, a superseded generation as [StaleScan], which [scan] drops silently.
     */
    private suspend fun ensureLive(active: Int) {
        currentCoroutineContext().ensureActive()
        if (active != generation) throw StaleScan()
    }

    private fun apply(step: RecoveryScanStep) {
        for (candidate in step.candidates) {
            if (candidate.key in seen) continue
            if (candidate.autoSelect) trySelect(candidate.key)
            seen = seen + candidate.key
        }
        candidates = step.candidates
        complete = step.complete
        status = step.status
    }

    /** Checks [key] unless the bound is reached; true when it is (or already was) checked. */
    private fun trySelect(key: String): Boolean {
        if (key !in selected && selected.size < maxSelections) selected = selected + key
        return key in selected
    }

    /** Checks or unchecks one row; false when the 40-account bound refuses it. */
    fun toggle(candidate: RecoveryCandidate): Boolean {
        if (candidate.key in selected) {
            selected = selected - candidate.key
            return true
        }
        return candidate.selectable && trySelect(candidate.key)
    }
}

/** A superseded scan stopping before its next core call ([RecoveryScanDriver.cancel]). */
private class StaleScan : Exception("the account search was replaced")

/** The write was not made: another is running, or the search restarted under it. */
class RestoreInterrupted : Exception("the account write was not made")

private const val PAUSED = "Account search paused. Check the network and retry."

/**
 * Commits the discovery picks in one vault write on [network] (the scan's network; tests default
 * to the store's); returns how many were restored.
 */
suspend fun WalletStore.restoreRecoveredAccounts(
    selections: List<RecoverySelection>,
    network: NetworkId = this.network,
): Int = accountCall(reload = false) { it.restoreRecoveredAccounts(network, selections) }.size

/**
 * "Find my other accounts": adds the picks to an unlocked wallet in one vault write on [network]
 * (the core refuses while recovery is pending), makes the first active, and reloads.
 * Returns how many were added.
 */
suspend fun WalletStore.importOwnAccounts(
    network: NetworkId,
    selections: List<RecoverySelection>,
): Int = accountCall { it.importOwnAccounts(network, selections) }.size

/**
 * Whether "Find my other accounts" is offered: a wallet with a phrase that has finished first-run
 * recovery. Unlike [hasRecoveryPhrase], a failed read hides it.
 */
val WalletStore.canFindOwnAccounts: Boolean
    get() =
        runCatching { walletCore.hasRecoveryPhrase() && !walletCore.recoveryPending() }.getOrDefault(false)

/** A write's failure in the reader's words: the core's refusal through [friendlyError], else [context]. */
fun recoveryFailure(
    error: Throwable,
    context: String,
): String = (error as? CoreException.InvalidInput)?.let { friendlyError(it.reason, context) } ?: context
