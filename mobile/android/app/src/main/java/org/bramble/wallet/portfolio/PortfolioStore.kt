package org.bramble.wallet.portfolio

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.bramble.core.AccountRecord
import org.bramble.core.ActivityBook
import org.bramble.core.ActivityDayGroup
import org.bramble.core.ActivityEntry
import org.bramble.core.ActivityView
import org.bramble.core.BalanceOutcome
import org.bramble.core.BalancePlan
import org.bramble.core.BalanceSnapshots
import org.bramble.core.BalanceView
import org.bramble.core.DisplayCurrency
import org.bramble.core.HomeRows
import org.bramble.core.NetworkId
import org.bramble.core.NetworkInfo
import org.bramble.core.PortfolioHero
import org.bramble.core.PriceBook
import org.bramble.core.PriceOutcome
import org.bramble.core.PricePlan
import org.bramble.core.PriceRequest
import org.bramble.core.PriceView
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyState
import org.bramble.core.RelaySignatureRefreshInterface
import org.bramble.core.RelaySignatureRow
import org.bramble.core.TokenPreferences
import org.bramble.core.TrackedToken
import org.bramble.core.UnifiedBalance
import org.bramble.core.balanceFailureCopy
import org.bramble.core.portfolioHero
import org.bramble.core.rpcLimits
import org.bramble.core.unifiedHomeBalances
import org.bramble.wallet.BuildConfig
import java.io.File

/**
 * Android counterpart of iOS `PortfolioStore`. The Rust core decides every rule and judges every response; this
 * class sequences reads, fails over across chain-id-verified endpoints ([PortfolioReads]), and
 * writes the documents the core produces into `noBackupFilesDir/portfolio/`. Activity is the
 * exception: the core owns the wallet's one activity log (submitted transactions and on-chain
 * history), read through [activity]. It is also the wallet's one balance read ([WalletStore]
 * derives Send's balances from it, see [rawBalances]). Results that land after a scope change or
 * lock carry an old generation and are dropped.
 */
class PortfolioStore(
    /** Where the core's portfolio documents are written (`noBackupFilesDir/portfolio/`). */
    internal val directory: File,
    /** The core's `activityBook()`: the one activity log. */
    private val activity: ActivityBook,
    /**
     * The wallet's `explorerFallbackAllowed`: it knows the RPC override, which turns the explorer
     * lane off, and answers false while locked.
     */
    private val explorerAllowed: (NetworkId, TokenPreferences) -> Boolean,
    /** Epoch milliseconds, as JavaScript's `Date.now()`. */
    internal val clock: () -> Double = { System.currentTimeMillis().toDouble() },
    /** The core's "Signed for relay" rows for an account (`relaySignatures`), newest first. */
    private val relayRows: (String) -> List<RelaySignatureRow> = { emptyList() },
    /**
     * The core's chain reads for an account's due relay rows (`relaySignatureRefresh`), null when
     * none is due; the core throttles it, so every Activity read may ask.
     */
    private val relayRefresh: (String, ULong) -> RelaySignatureRefreshInterface? = { _, _ -> null },
) {
    /**
     * The account a portfolio is read for.
     *
     * @property accountId The account record id (`activityAccountId`'s form).
     * @property address The account's public address.
     * @property network The network it is read on, with its RPC endpoints.
     */
    data class Scope(
        val accountId: String,
        val address: String,
        val network: NetworkInfo,
    )

    /** The core's token preferences (tracked, hidden, display currency), loaded from disk. */
    var preferences = TokenPreferences(readDocument(directory, "preferences"))
        private set
    private var prices = PriceBook(readDocument(directory, "prices"))
    private var snapshots = BalanceSnapshots(readDocument(directory, "snapshots"))

    private val _scope = MutableStateFlow<Scope?>(null)

    /** The account being shown; null while locked. */
    val scope: StateFlow<Scope?> = _scope.asStateFlow()

    private val _balances = MutableStateFlow<BalanceView?>(null)

    /** The latest balances the core accepted for [scope]; null until the first read lands. */
    val balances: StateFlow<BalanceView?> = _balances.asStateFlow()

    private val _balanceError = MutableStateFlow<String?>(null)

    /** The core's failure copy when balances could not be read and nothing was saved. */
    val balanceError: StateFlow<String?> = _balanceError.asStateFlow()

    private val _priceView = MutableStateFlow<PriceView?>(null)

    /** Prices in the display currency, as the core last judged them. */
    val priceView: StateFlow<PriceView?> = _priceView.asStateFlow()

    private val _home = MutableStateFlow<HomeRows?>(null)

    /** Home's visible and hidden rows, derived by the core from [balances]. */
    val home: StateFlow<HomeRows?> = _home.asStateFlow()

    private val _hero = MutableStateFlow(PortfolioHero(null, null, null))

    /** The portfolio total shown at the top of Home. */
    val hero: StateFlow<PortfolioHero> = _hero.asStateFlow()

    private val _currency = MutableStateFlow<DisplayCurrency>(preferences.displayCurrency())

    /** The display currency, as stored in [preferences]. */
    val currency: StateFlow<DisplayCurrency> = _currency.asStateFlow()

    private val _activityView = MutableStateFlow<ActivityView?>(null)

    /** The scope's activity, from the core's log; null until read. */
    val activityView: StateFlow<ActivityView?> = _activityView.asStateFlow()

    private val _relays = MutableStateFlow(emptyList<RelaySignatureRow>())

    /** The scope's "Signed for relay" rows, shown above the feed and never part of it. */
    val relays: StateFlow<List<RelaySignatureRow>> = _relays.asStateFlow()

    internal val mutableFeed = MutableStateFlow(ActivityFeedState())

    /**
     * What the Activity screen shows: the feed under the person's filter, which resets on a scope
     * change or lock, as the extension's view state does.
     */
    val feed: StateFlow<ActivityFeedState> = mutableFeed.asStateFlow()

    /** [feed]'s rows grouped by UTC day (one untitled group for the amount sort), as the core renders them. */
    val groups: List<ActivityDayGroup> get() = feed.value.groups

    /**
     * The stored entry behind each row of [groups], in the same shape. A row cannot be found by its
     * hash: a swap's legs are separate entries that share one.
     */
    val groupEntries: List<List<ActivityEntry>> get() = feed.value.entries

    /** The scope's whole feed: every row, not the filtered view. */
    val activityEntries: List<ActivityEntry> get() =
        if (scope.value !=
            null
        ) {
            activityView.value?.entries.orEmpty()
        } else {
            emptyList()
        }

    private val _historyLoading = MutableStateFlow(false)

    /** True while an Activity history read is in flight; the Activity header shows a spinner. */
    val historyLoading: StateFlow<Boolean> = _historyLoading.asStateFlow()

    private val _unified = MutableStateFlow(emptyList<UnifiedBalance>())

    /** Home rows with private value summed in (`unifiedHomeBalances` over the visible rows). */
    val unified: StateFlow<List<UnifiedBalance>> = _unified.asStateFlow()
    private var privacyReading: PrivacyReading = PrivacyReading.Idle
    private var privacyState: PrivacyState? = null
    private var generation = 0

    /** The scope generation; a read that finishes under a different one is dropped. */
    internal val readGeneration: Int get() = generation

    /** The core's price and chart cache, for the chart read (`PortfolioCharts.kt`). */
    internal val priceBook: PriceBook get() = prices

    /** The core's saved balances, written with the other documents (`PortfolioTokens.kt`). */
    internal val balanceSnapshots: BalanceSnapshots get() = snapshots

    /**
     * Moves the portfolio's HTTP reads (prices, charts, explorer, JSON-RPC); never throws for a
     * failure. Replaceable only in a debug build, so instrumented tests can answer offline, as
     * iOS's Debug-only stub; a release build refuses.
     */
    internal var transport: PortfolioTransport = BoundedHttp
        set(value) {
            check(BuildConfig.DEBUG) { "the portfolio transport is fixed in a release build" }
            field = value
            reads = PortfolioReads(value, rpcLimits())
        }

    /** The JSON-RPC reads over [transport]. */
    internal var reads = PortfolioReads(transport, rpcLimits())
        private set

    /** No prices yet, in the display currency. */
    val emptyPrices get() = PriceView(currency.value, emptyList(), emptyList(), null, false)

    /**
     * Bumped whenever the token preferences change. The core's preferences object is not
     * observable, so a screen listing [tracked] collects this and [scope] to redraw on Show or Add.
     */
    internal val preferencesRevision = MutableStateFlow(0)

    /** The scope's tracked tokens (Home, token detail, Send); empty while locked. */
    val tracked: List<TrackedToken> get() = scope.value?.let { preferences.tracked(it.network.network) } ?: emptyList()
    private val addresses get() = tracked.map { it.token.address }

    /** Tokens hidden from Home, whose private balances Home must not count either. */
    val hiddenTokenAddresses: List<String> get() = hiddenTokenAddresses(tracked)

    /** Enters the account's scope; its id is the account record id (`activityAccountId`'s form). */
    suspend fun load(
        account: AccountRecord,
        network: NetworkInfo,
    ) {
        val id = account.id
        val next = Scope(id, account.address, network)
        if (scope.value != next) {
            // The names the search resolves belong to the network's address book, not the scope,
            // and the screen sends them only when they change: they outlive the reset.
            val contacts = feed.value.contacts
            lock()
            mutableFeed.value = ActivityFeedState(contacts = contacts)
            _scope.value = next
        }
        (snapshots.plan(id, network.network, clock(), true, false) as? BalancePlan.Serve)?.let {
            _balances.value =
                it.view
        }
        (prices.plan(network.network, addresses, currency.value, clock(), true) as? PricePlan.Serve)?.let {
            _priceView.value =
                it.view
        }
        _activityView.value = activity.cached(id, network.network)
        recompute()
        refresh(force = false)
    }

    /**
     * Serves or reloads balances as the core plans (a [force] reload skips the cache), then prices.
     * A failed read keeps the saved balances or shows the core's failure copy; it never throws.
     */
    suspend fun refresh(force: Boolean) {
        val current = scope.value ?: return
        val gen = generation
        when (val plan = snapshots.plan(current.accountId, current.network.network, clock(), false, force)) {
            is BalancePlan.Serve -> {
                _balances.value = plan.view
            }

            is BalancePlan.Empty -> {
                // Nothing cached to serve and nothing to load.
            }

            is BalancePlan.Load -> {
                val tokens = tracked.map { it.token }
                val outcome =
                    reads.firstAnswer(current.network) { url -> reads.balancesAt(current.address, tokens, url) }
                if (gen != generation) return
                if (outcome is BalanceOutcome.Balances) {
                    _balances.value =
                        snapshots.loaded(current.accountId, current.network.network, outcome.rows, clock())
                    _balanceError.value = null
                    recompute() // Home shows the main rows while the held-token probe reads.
                    trackHeldTokens(gen, force)?.let { held ->
                        val all = outcome.rows + held
                        _balances.value = snapshots.loaded(current.accountId, current.network.network, all, clock())
                    }
                } else {
                    val saved = snapshots.failed(current.accountId, current.network.network)
                    if (saved !=
                        null
                    ) {
                        _balances.value = saved
                    } else {
                        _balanceError.value = balanceFailureCopy(outcome == null)
                    }
                }
                // The probe suspends: a lock or a wallet removal meanwhile must not rewrite the files.
                directory.takeIf { gen == generation }?.let { persistDocuments(it, preferences, prices, snapshots) }
            }
        }
        // Rows before prices, as iOS: Home must not read "No tracked balances" while prices load.
        recompute()
        refreshPrices()
    }

    /** Serves or fetches prices for the tracked tokens as the core plans; failures are the core's to judge. */
    suspend fun refreshPrices() {
        val current = scope.value ?: return
        val gen = generation
        val now = clock()
        when (val plan = prices.plan(current.network.network, addresses, currency.value, now, false)) {
            is PricePlan.Serve -> {
                _priceView.value = plan.view
            }

            is PricePlan.Fetch -> {
                val outcomes = transport.fetchPrices(plan.requests)
                if (gen != generation) return
                _priceView.value = prices.apply(current.network.network, addresses, currency.value, outcomes, now)
                persistDocuments(directory, preferences, prices, snapshots)
            }
        }
        recompute()
    }

    /**
     * Starkscan when permitted and answering, else the RPC scan with failover; see iOS. Then the
     * "Signed for relay" rows the core says are due, whether or not history was.
     */
    suspend fun refreshActivity(force: Boolean) {
        val current = scope.value ?: return
        val gen = generation
        val now = clock()
        _relays.value = relayRows(current.accountId)
        if (activity.historyDue(current.accountId, current.network.network, force, now)) {
            val target = ActivityTarget(current.accountId, current.network, tracked.map { it.token }, now)
            _historyLoading.value = true
            val view =
                try {
                    reads.activityView(activity, explorerAllowed(current.network.network, preferences), target) {
                        gen == generation
                    }
                } finally {
                    if (gen == generation) _historyLoading.value = false
                }
            if (view != null && gen == generation) {
                _activityView.value = view
                persistDocuments(directory, preferences, prices, snapshots)
                recompute()
            }
        }
        val refresh = relayRefresh.takeIf { gen == generation }?.invoke(current.accountId, now.toULong())
        refresh?.let { reads.relayRows(it, current.network) { gen == generation } }?.let { _relays.value = it }
    }

    /** Stores [next] as the display currency and re-reads prices in it. */
    suspend fun setCurrency(next: DisplayCurrency) {
        preferences.setDisplayCurrency(next)
        _currency.value = next
        persistDocuments(directory, preferences, prices, snapshots)
        refreshPrices()
    }

    /** Leaves the scope and drops every shown value; reads still in flight are then discarded. */
    fun lock() {
        generation += 1
        _scope.value = null
        _balances.value = null
        _balanceError.value = null
        _priceView.value = null
        _home.value = null
        _unified.value = emptyList()
        privacyReading = PrivacyReading.Idle
        privacyState = null
        _hero.value = PortfolioHero(null, null, null)
        _activityView.value = null
        _relays.value = emptyList()
        mutableFeed.value = ActivityFeedState()
        _historyLoading.value = false
    }

    /** Re-reads the scope's activity from the core's log (after a send was recorded or settled). */
    fun reloadActivity() {
        val current = scope.value ?: return
        _activityView.value = activity.cached(current.accountId, current.network.network)
        _relays.value = relayRows(current.accountId)
        recompute()
    }

    /** Locks, then deletes every stored document (wallet removal) and starts from empty preferences. */
    fun deleteFiles() {
        lock()
        directory.deleteRecursively()
        preferences = TokenPreferences(null)
        prices = PriceBook(null)
        snapshots = BalanceSnapshots(null)
        _currency.value = preferences.displayCurrency()
    }

    /** Takes the latest private reading (PrivacyModel) and recomputes the unified rows and hero. */
    fun setPrivacy(
        reading: PrivacyReading,
        state: PrivacyState?,
    ) {
        privacyReading = reading
        privacyState = state
        recompute()
    }

    /** Recomputes Home's rows, hero and activity groups from the current documents and readings. */
    internal fun recompute() {
        val view = priceView.value ?: emptyPrices
        val loaded = balances.value
        _home.value = loaded?.let { preferences.homeRows(it.balances) }
        val current = scope.value
        _unified.value =
            if (current != null && home.value != null) {
                unifiedHomeBalances(
                    current.network.network,
                    home.value!!.visible,
                    hiddenTokenAddresses,
                    privacyReading,
                    privacyState,
                )
            } else {
                emptyList()
            }
        _hero.value = portfolioHero(home.value?.let { unified.value.map { it.balance } }, view, scope.value != null)
        refilter()
    }
}

/** A stored document's text, or null when it is missing or unreadable (the core then starts empty). */
private fun readDocument(
    directory: File,
    name: String,
) = runCatching { File(directory, "$name.json").readText() }.getOrNull()

/** Writes the core's documents, each through a temporary file renamed over the old one. */
internal fun persistDocuments(
    directory: File,
    preferences: TokenPreferences,
    prices: PriceBook,
    snapshots: BalanceSnapshots,
) {
    directory.mkdirs()

    fun write(
        name: String,
        text: String,
    ) {
        val target = File(directory, "$name.json")
        val temp = File(directory, "$name.json.tmp")
        temp.writeText(text)
        temp.renameTo(target)
    }
    preferences.persisted()?.let { write("preferences", it) }
    write("prices", prices.persisted())
    write("snapshots", snapshots.persisted())
}

/** One price request per address, posted together; the core judges each outcome. */
private suspend fun PortfolioTransport.fetchPrices(requests: List<PriceRequest>): List<PriceOutcome> =
    coroutineScope {
        requests.map { r -> async { PriceOutcome(r.address, perform(r.request)) } }.awaitAll()
    }

/**
 * The wallet's own USD prices for [addresses] on the active network, for the gasless fee reference
 * (`GASLESS_POLICY` pins USD): served from cache when fresh, else fetched once into the cache. Null
 * while locked or off mainnet (the book serves nothing there).
 */
suspend fun PortfolioStore.gaslessPrices(addresses: List<String>): PriceView? {
    val net = scope.value?.network?.network ?: return null
    val now = clock()
    return when (val plan = priceBook.plan(net, addresses, DisplayCurrency.USD, now, false)) {
        is PricePlan.Serve -> {
            plan.view
        }

        is PricePlan.Fetch -> {
            priceBook.apply(
                net,
                addresses,
                DisplayCurrency.USD,
                transport.fetchPrices(plan.requests),
                now,
            )
        }
    }
}
