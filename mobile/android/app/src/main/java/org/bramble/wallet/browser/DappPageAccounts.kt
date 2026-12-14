package org.bramble.wallet.browser

import org.bramble.core.NetworkId
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/**
 * The open page's side of `accountsChanged` (wallet-core `docs/dapp-host.md`), as iOS
 * `DappPageAccounts`: the account list that page was last given, and the diff against a fresh
 * [read], as the extension's `pageEventsFor` decides it. [DappRequestSink] owns the one instance and
 * records what each account reply gave; a new page starts with nothing given. Main thread only.
 * `read` is the core's silent `wallet_requestAccounts` for an origin on the shown network: the
 * addresses, or null when it did not answer with a list.
 */
internal class DappPageAccounts(
    private val read: (origin: String, shown: NetworkId) -> List<String>?,
) {
    /**
     * The committed document's origin, null before the first. A failed navigation leaves the
     * document on screen, so only a commit changes it.
     */
    var origin: String? = null
        private set

    /** Posts `accountsChanged` with a list to the page at an origin; the browser sets it. */
    var emit: ((origin: String, accounts: List<String>) -> Unit)? = null

    /** The list the page was last given, null until it was given one. */
    private var given: List<String>? = null

    /**
     * The main frame committed [origin]. A new document starts with nothing given, even on the same
     * origin. A same-document navigation ([newDocument] false: `pushState`, a hash change, which is
     * how a single-page app changes route) keeps what the page was given, so a later lock or revoke
     * still reaches it; one that somehow lands on another origin starts over.
     */
    fun committed(
        origin: String?,
        newDocument: Boolean = true,
    ) {
        if (!newDocument && origin == this.origin) return
        this.origin = origin
        given = null
    }

    /** The page was answered [addresses] (read by [addresses]) to one of [METHODS]; null changes nothing. */
    fun gave(addresses: List<String>?) {
        addresses?.let { given = it }
    }

    /**
     * The one entry point after a wallet change that can change what a page sees (a revoke, the
     * active account or network, a hidden account or multisig, lock and unlock): re-reads the open
     * page's accounts without a card and emits `accountsChanged` when they differ from what the page
     * was given. A page never given accounts is told only once it has some. [shown] is the network
     * the wallet shows.
     */
    fun refresh(shown: NetworkId) {
        val origin = origin ?: return
        val now = read(origin, shown)
        if (now == null || given?.let { it == now } ?: now.isEmpty()) return
        given = now
        emit?.invoke(origin, now)
    }

    /** The account methods and the host's re-read. */
    companion object {
        /** The methods whose result gives the page its account list. */
        val METHODS = setOf("wallet_requestAccounts", "mc_requestAccounts", "mc_accounts")

        /** The re-read the host sends after a wallet change: it never queues a card. */
        const val SILENT_PARAMS = """{"silent_mode":true}"""

        /**
         * The addresses in an account method's result: `wallet_requestAccounts` answers a list of
         * addresses, `mc_*` an object whose `accounts` each carry an `address`. Null for anything else.
         */
        fun addresses(result: String): List<String>? {
            val value = runCatching { JSONTokener(result).nextValue() }.getOrNull()
            val items =
                when (value) {
                    is JSONArray -> items(value)
                    is JSONObject -> value.optJSONArray("accounts")?.let(::items)
                    else -> null
                } ?: return null
            val addresses =
                items.mapNotNull { item ->
                    when (item) {
                        is String -> item.takeIf { value is JSONArray }
                        is JSONObject -> item.opt("address") as? String
                        else -> null
                    }
                }
            return addresses.takeIf { it.size == items.size }
        }

        private fun items(array: JSONArray): List<Any?> = List(array.length()) { array.opt(it) }
    }
}
