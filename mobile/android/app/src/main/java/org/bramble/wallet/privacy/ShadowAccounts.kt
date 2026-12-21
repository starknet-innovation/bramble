package org.bramble.wallet.privacy

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.bramble.core.Strk20ShadowScope
import org.bramble.core.WalletCore
import org.bramble.wallet.WalletStore
import org.bramble.wallet.browser.DappCopy
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.EmptyState
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.errors.friendlyError
import org.bramble.wallet.send.LocalShowActivity
import org.bramble.wallet.ui.collectAccounts
import org.bramble.wallet.ui.collectNetworkLabel

/**
 * Settings › Shadow accounts (the extension's `shadow-accounts-ui.ts`), twin of the iOS
 * `ShadowAccounts`: the active account's recorded STRK20 shadow scopes, read from the encrypted
 * vault (`strk20ShadowScopes`) with no network read. The origins say which sites the person used
 * privately, so nothing here logs, persists or reports them.
 */
object ShadowAccounts {
    /**
     * The account's recorded scopes for its network's pool; null without an account (locked) or
     * when the core refuses the read (an account with no private route).
     */
    fun read(
        core: WalletCore,
        accountId: String?,
    ): List<Strk20ShadowScope>? = accountId?.let { runCatching { core.strk20ShadowScopes(it) }.getOrNull() }

    /**
     * Settings shows the row once the account has a record, or while any STRK20 write is on (the
     * gate "Unlock private transactions" uses): only a write can record a scope.
     */
    fun shown(
        scopes: List<Strk20ShadowScope>?,
        anyWrite: Boolean,
    ): Boolean = anyWrite || !scopes.isNullOrEmpty()

    /** The recorded nonces as the extension labels a shadow account: `#1, #2`, in base 10. */
    fun nonces(scope: Strk20ShadowScope): String = scope.nonces.joinToString(", ", transform = ShadowBalances::label)

    /** Under the row of a scope recorded under another anonymizer (`current == false`). */
    fun otherAnonymizer(scope: Strk20ShadowScope): String =
        DappCopy.shadowAccountsOtherAnonymizer.replace("{address}", scope.anonymizer)
}

/** The active account's recorded scopes ([ShadowAccounts.read]). */
fun WalletStore.shadowScopes(): List<Strk20ShadowScope>? = ShadowAccounts.read(walletCore, activeRecord?.id)

/**
 * `shadowAccountsFlow`: one row per recorded scope with its site, label and nonces. A scope recorded
 * under another anonymizer is listed in muted text with the reason it cannot be reached; any other
 * has Check balances, which lists its shadow accounts, each with Sweep while it holds a tracked
 * token and private sends are on.
 */
@Composable
fun ShadowAccountsScreen(
    store: WalletStore,
    back: () -> Unit,
) {
    val accountId = store.collectAccounts().active?.id
    var loaded by remember { mutableStateOf(false) }
    // The records, or null when the read failed.
    var scopes by remember { mutableStateOf<List<Strk20ShadowScope>?>(null) }
    // ponytail: the open sweep is screen state; a confirmed one keeps settling in the store's scope
    // after a recreation, but its receipt is not shown again. Hold it on the store if that matters.
    var sweeping by remember { mutableStateOf<Strk20Sweep?>(null) }
    val showActivity = LocalShowActivity.current
    // Re-read when a sweep closes: its review records a scan-window nonce in the vault.
    LaunchedEffect(accountId, sweeping == null) {
        scopes = withContext(Dispatchers.Default) { store.shadowScopes() }
        loaded = true
    }
    sweeping?.let { sweep ->
        DisposableEffect(sweep) { onDispose { sweep.close() } }
        // System back leaves the sweep for the list, as its header's back does, not the whole flow.
        BackHandler { sweeping = null }
        ShadowSweepScreen(store, sweep, viewActivity = showActivity, leave = { sweeping = null })
        return
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(DappCopy.shadowAccountsTitle, network = store.collectNetworkLabel(), back = back)
        Text(
            DappCopy.shadowAccountsReadReason,
            color = LocalSkin.current.muted,
            style = textStyle(BrambleTypeScale.body),
        )
        val listed = scopes
        when {
            !loaded -> {}

            listed == null -> {
                EmptyState(friendlyError("shadow_accounts_unavailable"))
            }

            listed.isEmpty() -> {
                EmptyState(DappCopy.shadowAccountsEmpty)
            }

            else -> {
                MenuGroup {
                    listed.forEachIndexed { index, scope ->
                        if (index > 0) MenuDivider()
                        key(accountId, scope.origin, scope.label) {
                            ScopeRow(store, scope) { nonce ->
                                sweeping =
                                    store.makeSweep(scope, nonce)?.apply { begin() }
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(BrambleSpace.lg))
    }
}

/** One scope, with Check balances and its answer while it is under the current anonymizer. */
@Composable
private fun ScopeRow(
    store: WalletStore,
    scope: Strk20ShadowScope,
    sweep: (String) -> Unit,
) {
    var outcome by remember { mutableStateOf<ShadowBalances.Outcome?>(null) }
    var checking by remember { mutableStateOf(false) }
    val coroutines = rememberCoroutineScope()
    val skin = LocalSkin.current
    val tone = if (scope.current) skin.text else skin.muted
    val mono = textStyle(BrambleTypeScale.mono, mono = true)
    Column(
        Modifier.fillMaxWidth().padding(horizontal = BrambleSpace.lg, vertical = BrambleSpace.md),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
    ) {
        Column(
            Modifier.semantics(mergeDescendants = true) {},
            verticalArrangement = Arrangement.spacedBy(BrambleSpace.xxs),
        ) {
            Text(
                scope.origin,
                color = tone,
                style = textStyle(BrambleTypeScale.mono, BrambleWeight.semibold, mono = true),
            )
            Text(scope.label, color = tone, style = textStyle(BrambleTypeScale.body))
            if (scope.nonces.isNotEmpty()) {
                Text(ShadowAccounts.nonces(scope), color = skin.muted, style = mono)
            }
            if (!scope.current) {
                val line = ShadowAccounts.otherAnonymizer(scope)
                Text(line, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
            }
        }
        if (scope.current) {
            PillButton(DappCopy.shadowAccountsCheck, kind = PillKind.SECONDARY, busy = checking) {
                checking = true
                coroutines.launch {
                    outcome = store.checkShadowBalances(scope)
                    checking = false
                }
            }
            outcome?.let { ShadowBalancesList(it, PrivacyWrites.capabilities.canSendPrivately, sweep) }
        }
    }
}
