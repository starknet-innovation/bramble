package org.bramble.wallet

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import org.bramble.core.AccountFamily
import org.bramble.core.AddressLookup
import org.bramble.core.CoreException
import org.bramble.core.NetworkInfo
import org.bramble.core.RecoveryCandidate
import org.bramble.core.RecoverySelection
import org.bramble.core.RpcRequest
import org.bramble.core.RpcResponse
import org.bramble.core.WalletCore
import org.bramble.wallet.errors.friendlyError
import java.io.IOException

// Finding one of this wallet's own accounts by its pasted address (A15b/c) for
// [RecoveryScanDriver], twin of the address half of iOS `RecoveryScanDriver.swift`. The core reads
// the pasted text, proves the phrase controls the account, and judges every reply; this file moves
// the bodies and builds the one selection shape. Addresses and replies are never logged.

/**
 * The one place a selection is built. The class travels with every non-OZ pick and the ladder with
 * every pick, so the core re-derives on the ladder the row was found on; the address travels only
 * with a row the core found by its pasted address.
 */
internal fun selectionFor(c: RecoveryCandidate): RecoverySelection =
    RecoverySelection(
        c.family,
        c.accountIndex,
        if (c.family == AccountFamily.OPEN_ZEPPELIN) null else c.classHash,
        c.ladder,
        if (c.byAddress) c.address else null,
    )

/** The finder's fallback line. */
internal const val FINDER_FALLBACK = "Couldn't check this account. Try again."

private const val LOOKUP_UNAVAILABLE = "account lookup unavailable"
private const val NOT_DEPLOYED = "no account at this address on this network"

/**
 * A lookup's refusal under the finder (`recovery-address-ui.ts`): not deployed names the network
 * searched; the rest through [friendlyError].
 */
internal fun finderLine(
    error: CoreException,
    network: String,
): String =
    when {
        error !is CoreException.InvalidInput -> FINDER_FALLBACK
        error.reason == NOT_DEPLOYED -> "No account found at this address on $network. Check the address and network."
        else -> friendlyError(error.reason, FINDER_FALLBACK)
    }

/**
 * One lookup of [address], round by round: primary bodies through `primaryRpcUrls()` (with the
 * transport's endpoint fallback), witness bodies to `witnessRpcUrl()` alone, both at once. A send
 * that fails answers no replies, which the core judges unreadable; a round with no reply from
 * either source ends the lookup as "account lookup unavailable". Throws the core's refusal.
 */
internal suspend fun lookupAddress(
    core: WalletCore,
    transport: RpcTransport,
    address: String,
    network: NetworkInfo,
): RecoveryCandidate =
    withContext(Dispatchers.Default) {
        AddressLookup(core, network.network, address).use { lookup ->
            val primary = network.copy(rpcUrls = lookup.primaryRpcUrls())
            val witness = network.copy(rpcUrls = listOf(lookup.witnessRpcUrl()))
            var result: RecoveryCandidate? = null
            while (result == null) {
                val round = lookup.requests()
                val (fromPrimary, fromWitness) =
                    coroutineScope {
                        val p = async { replies(transport, round.primary, primary) }
                        val w = async { replies(transport, round.witness, witness) }
                        p.await() to w.await()
                    }
                result = lookup.submit(fromPrimary, fromWitness)
                if (result == null && fromPrimary.isEmpty() && fromWitness.isEmpty()) {
                    throw CoreException.InvalidInput(LOOKUP_UNAVAILABLE)
                }
            }
            result
        }
    }

private suspend fun replies(
    transport: RpcTransport,
    requests: List<RpcRequest>,
    network: NetworkInfo,
): List<RpcResponse> {
    if (requests.isEmpty()) return emptyList()
    return try {
        transport.send(requests, network)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (ignored: IOException) {
        emptyList()
    } catch (ignored: IllegalStateException) {
        emptyList()
    }
}
