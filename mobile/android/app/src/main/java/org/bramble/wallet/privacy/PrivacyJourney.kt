package org.bramble.wallet.privacy

import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.compose.viewModel
import org.bramble.core.DeploymentState
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyBlocker
import org.bramble.core.PrivacyEntry
import org.bramble.core.PrivacyReading
import org.bramble.core.PrivacyRegistration
import org.bramble.core.privacyEntry
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.FlowHeader
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.TaskList
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.portfolio.tokensChanged
import org.bramble.wallet.send.RpcEndpoint
import org.bramble.wallet.strkFunded
import org.bramble.wallet.ui.collectNetworkLabel

/**
 * How the privacy journey learns more than the store already knows.
 *
 * @property reading the private-balance reading as it stands now.
 * @property checkDeployment reads the account's deployment from the chain; `UNKNOWN` on failure.
 * @property read runs one fresh private-balance read, after which [reading] reports its result.
 */
data class PrivacyJourneyReads(
    val reading: () -> PrivacyReading,
    val checkDeployment: suspend () -> DeploymentState,
    val read: suspend () -> Unit,
)

/**
 * `startJourney` / `continueJourney`, twin of the iOS `PrivacyJourney.start`, decided by the
 * core's [privacyEntry] from [deployment] (the store's last judgement, never assumed) and
 * [strkFunded] (the loaded public STRK balance is above zero, null while unread: only a loaded
 * zero turns an undeployed account's Deploy blocker into Fund). The host only reads what an
 * answer asks for through [reads], a deployment check or one fresh private-balance read, and asks
 * again. A deployment that still cannot be judged, or a second `Discovering`, ends at the service
 * blocker with its hint. Never throws for a network failure: the reads report `UNKNOWN` or a
 * failed reading.
 */
suspend fun resolvePrivacyJourney(
    network: NetworkId,
    deployment: DeploymentState,
    strkFunded: Boolean?,
    reads: PrivacyJourneyReads,
): PrivacyJourneyBlock {
    var known = deployment
    var afterRead = false
    var stop: PrivacyJourneyBlock? = null
    while (stop == null) {
        stop =
            when (val entry = privacyEntry(network, known, strkFunded, reads.reading(), afterRead)) {
                is PrivacyEntry.Blocked -> {
                    PrivacyJourneyBlock(entry.blocker, journeyHint(entry.blocker))
                }

                // The core's own answers once its `CAPABILITIES` allow the write (wallet-core
                // v0.15.0); Unsupported stands if the screen cannot be opened.
                is PrivacyEntry.Shield, is PrivacyEntry.Activate -> {
                    PrivacyJourneyBlock(PrivacyBlocker.UNSUPPORTED, null, opens = entry)
                }

                is PrivacyEntry.CheckDeployment -> {
                    known = reads.checkDeployment()
                    PrivacyJourneyBlock(PrivacyBlocker.SERVICE, PrivacyCopy.deploymentUnchecked)
                        .takeIf { known == DeploymentState.UNKNOWN }
                }

                is PrivacyEntry.Discovering -> {
                    // One fresh read; a second `Discovering` after it ends at the service blocker.
                    val readNow = !afterRead
                    if (readNow) {
                        reads.read()
                        afterRead = true
                    }
                    PrivacyJourneyBlock(PrivacyBlocker.SERVICE, PrivacyCopy.blockedServiceTitle).takeIf { !readNow }
                }
            }
    }
    return stop
}

/**
 * Where the privacy journey stopped. Mobile submits nothing yet (docs/privacy.md §1), so every
 * journey ends at a blocker.
 *
 * @property blocker the core's blocker for this account and network.
 * @property hint the reason line under it, or null when the blocker's own copy says it all.
 * @property opens the core's Shield or Activate answer, when it named the screen to open.
 */
data class PrivacyJourneyBlock(
    val blocker: PrivacyBlocker,
    val hint: String?,
    val opens: PrivacyEntry? = null,
)

/**
 * The reason line under a blocker: what to do before coming back (deploy, or deposit STRK).
 * Service text is never shown, so a failed read has the fallback.
 */
private fun journeyHint(blocker: PrivacyBlocker): String? =
    when (blocker) {
        PrivacyBlocker.DEPLOY -> PrivacyCopy.deployRequired
        PrivacyBlocker.FUND -> PrivacyCopy.fundsRequired
        PrivacyBlocker.SERVICE -> PrivacyCopy.blockedServiceTitle
        else -> null
    }

/**
 * Re-reads the active account's private balances and feeds them to the portfolio's Home rows and
 * hero (`unifiedHomeBalances`); a reading for another scope is dropped by [PrivacyModel].
 */
suspend fun WalletStore.refreshPrivacy(quiet: Boolean = false) {
    val account = activeRecord
    if (account == null) {
        privacy.reset()
    } else {
        privacy.retain(network.value, account.id)
        val finished = privacy.refresh(walletCore, networkInfo, account.id, portfolio.preferences, quiet)
        // A finished read may have tracked a privately held curated token: save and redraw Home.
        if (finished) portfolio.tokensChanged()
    }
    portfolio.setPrivacy(privacy.reading.value, privacy.state.value)
}

/** Whether the journey should activate: a settled unregistered reading, and a build that registers. */
private fun WalletStore.activates(): Boolean =
    privacy.reading.value == PrivacyReading.Settled(PrivacyRegistration.UNREGISTERED) &&
        PrivacyWrites.capabilities.canRegister

/**
 * Activation for the active account, over the store's RPC transport (a fixture node in
 * instrumented tests). Its plan is tracked, so a lock closes it; an accepted registration
 * re-reads the private balances. Null while locked.
 */
fun WalletStore.makeActivation(): Strk20Activation? {
    val account = activeRecord ?: return null
    val info = networkInfo
    val transport = rpc.transport
    val core = walletCore
    return Strk20Activation(
        prepare = { core.prepareStrk20Registration(account.id) },
        network = info,
        proof = {
            Strk20ProofDriver(
                RpcEndpoint(info, transport),
                info.network,
                { SystemClock.elapsedRealtime().toULong() },
            )
        },
        reading = privacy.state.value,
        track = { plans += it },
        registered = { privateWriteLanded(account.id, balances = false) { privacyRegistered } },
    )
}

/**
 * The shield [stop] opens: the core's Shield answer, or Unsupported read as "open the shield" (a
 * token screen's Shield, whose first shield also activates, or a registered account; only when
 * the build offers shielding).
 */
private fun WalletStore.shieldFor(
    stop: PrivacyJourneyBlock,
    token: String?,
): Strk20Shield? =
    when (stop.opens) {
        is PrivacyEntry.Shield -> {
            makeShield(token)
        }

        null -> {
            makeShield(token).takeIf {
                stop.blocker == PrivacyBlocker.UNSUPPORTED &&
                    PrivacyWrites.capabilities.canShield &&
                    (token != null || privacy.reading.value == PrivacyReading.Settled(PrivacyRegistration.REGISTERED))
            }
        }

        else -> {
            null
        }
    }

/**
 * A self-paid shield of [tokenAddress] (STRK when null) for the active account; null while locked
 * or for a token this network does not bundle. Its plan is tracked, so a lock closes it.
 */
fun WalletStore.makeShield(tokenAddress: String?): Strk20Shield? {
    val account = activeRecord
    val info = networkInfo
    val token = info.tokens.firstOrNull { tokenAddress?.equals(it.address, ignoreCase = true) ?: (it.symbol == "STRK") }
    if (account == null || token == null) return null
    val transport = rpc.transport
    val core = walletCore
    return Strk20Shield(
        token,
        prepare = { amount -> core.prepareStrk20Shield(account.id, token.address, amount, null) },
        proof = {
            Strk20ProofDriver(
                RpcEndpoint(info, transport),
                info.network,
                { SystemClock.elapsedRealtime().toULong() },
            )
        },
        track = { shieldPlans += it },
        shielded = { privateWriteLanded(account.id) },
    )
}

/** The journey for the active account, from the store's deployment and privacy reading. */
suspend fun WalletStore.privacyJourney(): PrivacyJourneyBlock {
    val account = activeRecord ?: return PrivacyJourneyBlock(PrivacyBlocker.SERVICE, PrivacyCopy.blockedServiceTitle)
    val info = networkInfo
    return resolvePrivacyJourney(
        network.value,
        deployment.value,
        strkFunded(),
        PrivacyJourneyReads(
            reading = { privacy.reading.value },
            checkDeployment = { rpc.deploymentState(account.address, info) },
            read = { refreshPrivacy() },
        ),
    )
}

/**
 * The privacy flow screen, twin of the iOS `PrivacyJourneyView`: the preparing wait while the
 * journey reads, then one blocker with its next step. Retry runs the journey again. [token] and
 * [unshield] are token detail's hand-off: Unshield opens the token's spend, Shield its shield.
 */
@Composable
fun PrivacyJourneyScreen(
    store: WalletStore,
    chooseNetwork: () -> Unit,
    back: () -> Unit,
    viewActivity: () -> Unit = back,
    token: String? = null,
    unshield: Boolean = false,
) {
    val journey = viewModel { PrivacyJourneyViewModel(store, token, unshield) }
    journey.spend?.let { return SpendJourney(store, it, back, viewActivity) }
    var attempt by remember { mutableIntStateOf(0) }
    var block by remember { mutableStateOf<PrivacyJourneyBlock?>(null) }
    var activation by remember { mutableStateOf<Strk20Activation?>(null) }
    var shield by remember { mutableStateOf<Strk20Shield?>(null) }
    DisposableEffect(Unit) {
        onDispose {
            activation?.close()
            shield?.close()
        }
    }
    LaunchedEffect(attempt) {
        block = null
        val stop = store.privacyJourney()
        shield = store.shieldFor(stop, journey.shieldToken)
        // The core folds "activate" into Unsupported (docs/privacy.md §11): an unregistered
        // reading there is activation, offered when the build allows it.
        val started =
            store.makeActivation().takeIf {
                shield == null &&
                    stop.blocker == PrivacyBlocker.UNSUPPORTED &&
                    (stop.opens is PrivacyEntry.Activate || (stop.opens == null && store.activates()))
            }
        if (started == null) {
            block = stop
        } else {
            activation = started
            started.start()
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        FlowHeader(PrivacyCopy.headerJourney, subtitle = "STRK", network = store.collectNetworkLabel(), back = back)
        val current = block
        val running = activation
        val shielding = shield
        if (shielding != null) {
            Strk20ShieldScreen(store, shielding, leave = back, viewActivity = viewActivity)
        } else if (running != null) {
            ActivationScreen(store, running, leave = back, viewActivity = viewActivity)
        } else if (current == null) {
            Preparing(back)
        } else {
            PrivacyBlockedScreen(
                current.blocker,
                current.hint,
                chooseNetwork = chooseNetwork,
                retry = { attempt += 1 },
                back = back,
            )
        }
    }
}

/**
 * The preparing wait (`privacy-views.ts` `preparing`, the discovering step): a spinner, the
 * title, the journey's task list with its first task under way, the hint, and the way back. No
 * body: the task list says what is happening.
 */
@Composable
private fun Preparing(back: () -> Unit) {
    val skin = LocalSkin.current
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
    ) {
        CircularProgressIndicator(color = skin.text, modifier = Modifier.size(BrambleControl.hit))
        Text(
            PrivacyCopy.preparingTitle,
            color = skin.text,
            style = textStyle(BrambleTypeScale.title, BrambleWeight.bold),
        )
        TaskList(
            listOf(
                PrivacyCopy.preparingTask1,
                PrivacyCopy.preparingTask2,
                PrivacyCopy.preparingTask3,
                PrivacyCopy.preparingTask4,
            ),
            active = 0,
        )
        Text(PrivacyCopy.preparingHint, color = skin.muted, style = textStyle(BrambleTypeScale.label))
        PillButton(PrivacyCopy.backToWallet, kind = PillKind.SECONDARY, onClick = back)
    }
}
