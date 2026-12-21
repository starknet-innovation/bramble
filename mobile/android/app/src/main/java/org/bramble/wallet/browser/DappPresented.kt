package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.MultisigRecord
import org.bramble.core.NetworkId
import org.bramble.wallet.NetworkPreference
import org.json.JSONException
import org.json.JSONObject

/**
 * The account sites see in place of the active one (wallet-core `docs/dapp-host.md`, "A presented
 * multisig"), as iOS `DappRequestSink.Presented`.
 */
sealed interface DappPresented {
    /** The active account. */
    data object Active : DappPresented

    /**
     * The saved multisig [id]. It is presented only while the active account is on its network, so
     * a host resolves it against that network's multisigs ([presentedMultisig]).
     */
    data class Multisig(
        val id: String,
    ) : DappPresented

    /** The selection file exists but cannot be opened: sites see no account. */
    data object Unreadable : DappPresented
}

/** The presented multisig among [multisigs] (the active network's), or null for the active account. */
internal fun DappPresented.presentedMultisig(multisigs: List<MultisigRecord>): MultisigRecord? =
    (this as? DappPresented.Multisig)?.let { presented -> multisigs.firstOrNull { it.id == presented.id } }

/**
 * Whether the presented multisig is on [network] but not yet in [multisigs] (the list still loading
 * after an unlock, a lock or a network switch): a card then waits and never falls back to the vault
 * account. A multisig on another network is not presented (the core shows the active account).
 */
internal fun DappPresented.multisigLoading(
    multisigs: List<MultisigRecord>,
    network: NetworkId,
): Boolean =
    this is DappPresented.Multisig &&
        id.startsWith(NetworkPreference.chainLabel(network) + ":") &&
        multisigs.none { it.id == id }

/** A presented multisig's stored threshold on an invoke card, null for a vault account's. */
internal fun multisigThreshold(kind: DappCard): UInt? = (kind as? DappCard.Invoke)?.multisigThreshold

/** A multisig's name, or the extension's fallback for an unnamed one. */
internal fun multisigName(record: MultisigRecord): String = record.name ?: DappCopy.multisigAccount

/** The first error message among [settled], as the core gave it, for the card to show. */
internal fun dappErrorMessage(settled: List<DappRequestSink.Settled>): String? =
    settled.firstNotNullOfOrNull { item ->
        try {
            JSONObject(item.json).optJSONObject("error")?.optString("message")?.takeIf { it.isNotEmpty() }
        } catch (ignored: JSONException) {
            null
        }
    }
