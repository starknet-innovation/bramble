package org.bramble.wallet.coordination

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import org.bramble.core.AccountRecord
import org.bramble.core.IntentState
import org.bramble.core.MultisigIntent
import org.bramble.core.MultisigIntentReview
import org.bramble.core.TokenPreferences
import org.bramble.core.supportedNetworks
import org.bramble.wallet.WalletStore
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Disclosure
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.send.RisksPanel
import org.bramble.wallet.ui.AddressClipboard
import org.bramble.wallet.ui.CopyButton
import org.bramble.wallet.ui.shortAddress

// One signing intent's card (M18), port of the iOS `MultisigIntentView.swift`: the core's summary
// and facts, each call's summary, the risk panel, its cost, the one action its state allows, and
// the exact identity and calls.

/**
 * The intent's card: the core's summary, each call's summary, the risk panel, its cost, the one
 * action its state allows, and the exact identity and calls. It opens the current signers
 * ([LocalMultisigOpen]) when they no longer match the intent. The core's review is read
 * when the card shows and whenever the intent changes; until it says the chain's signers still
 * match, nothing is signed or submitted. A refusal may mark the intent stale, so it is reread
 * either way.
 */
@Composable
internal fun IntentCard(
    store: WalletStore,
    intent: MultisigIntent,
    removed: () -> Unit,
    changed: (MultisigIntent) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf(false) }
    var review by remember { mutableStateOf<MultisigIntentReview?>(null) }
    var reviewed by remember { mutableStateOf(false) }
    // The multisig's stored intents, read with the review, to tell a fee-updated version apart.
    var siblings by remember { mutableStateOf(emptyList<MultisigIntent>()) }
    // A stale intent's fee-updated version already stored (`multisigFeeReplacement`).
    var replacement by remember { mutableStateOf<MultisigIntent?>(null) }
    LaunchedEffect(intent) {
        reviewed = false
        val read = store.coordination.review(intent, store.portfolio.preferences)
        val stored = store.coordination.storedIntents(intent.multisigId)
        val updated = if (intent.state == IntentState.STALE) storedReplacement(store, intent) else null
        // A newer intent cancelled this read; its own effect lands instead.
        ensureActive()
        review = read
        siblings = stored
        replacement = updated
        reviewed = true
    }
    // An action that hands back a newer intent itself skips the reread of this (stale) id.
    val handedBack = remember { BooleanArray(1) }
    val hand: (MultisigIntent) -> Unit = { changed(it).also { handedBack[0] = true } }
    val run = { body: suspend () -> String? ->
        // Busy before the coroutine starts, so a second tap in the same frame cannot submit twice.
        busy = true
        handedBack[0] = false
        scope.launch {
            val outcome = runCatching { body() }
            failed = outcome.isFailure
            result = outcome.getOrElse { (it as? MultisigTxException)?.message ?: describeRefusal(it) }
            if (!handedBack[0]) rereadIntent(store, intent, changed)
            busy = false
        }
    }
    IntentFacts(store, intent, review, intentKicker(intent, siblings))
    if (reviewed && isOpen(intent)) RisksPanel(MultisigTxText.risks(review))
    IntentCost(intent)
    val fresh = if (reviewed) review?.hasFreshAuthority == true else null
    val facts = CardFacts(fresh, replacement != null, isFeeReplacement(intent, siblings))
    val calls = CardCalls(hand) { body -> run(body) }
    IntentActions(store, intent, busy, facts, calls)
    if (intent.state == IntentState.COLLECTING && fresh == true) {
        PasteSignature(store, intent, busy, calls) {
            result = MultisigCopy.intentsInvalidSignature
            failed = true
        }
    }
    StatusLine(result, if (failed) StatusTone.DANGER else StatusTone.POSITIVE)
    IntentTechnical(store, intent, busy) {
        run {
            store.coordination.remove(intent)
            store.showNotice(MultisigCopy.intentsDeleted)
            removed()
            MultisigCopy.intentsDeleted
        }
    }
}

/** Hands [changed] the intent as stored now, so a refusal that marked it stale shows. */
private suspend fun rereadIntent(
    store: WalletStore,
    intent: MultisigIntent,
    changed: (MultisigIntent) -> Unit,
) {
    store.coordination
        .intents(intent.multisigId)
        .firstOrNull { it.id == intent.id }
        ?.let(changed)
}

/**
 * What the card's review read says beside the intent: whether the chain's signers still match
 * ([fresh], null while reading), whether a stale intent has a fee-updated version stored, and
 * whether this intent is one.
 */
private data class CardFacts(
    val fresh: Boolean?,
    val hasReplacement: Boolean,
    val isReplacement: Boolean,
)

/** The summary panel under its label, with each call's summary, and the hash once it was sent. */
@Composable
private fun IntentFacts(
    store: WalletStore,
    intent: MultisigIntent,
    review: MultisigIntentReview?,
    kicker: String?,
) {
    val skin = LocalSkin.current
    Column(
        Modifier
            .fillMaxWidth()
            .background(skin.panel, RoundedCornerShape(BrambleRadius.lg))
            .padding(BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
    ) {
        kicker?.let {
            Text(
                it,
                color = if (intent.state == IntentState.STALE) skin.danger else skin.muted,
                style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
            )
        }
        Text(intent.summary, color = skin.text, style = textStyle(BrambleTypeScale.body, BrambleWeight.bold))
        review?.calls?.forEach { Caption(it.summary) }
    }
    intent.broadcastTransactionHash?.let { hash ->
        Row {
            Caption(MultisigTxText.SUBMITTED_KICKER + " · " + shortAddress(hash))
            CopyButton(store, hash, MultisigTxText.COPY_HASH)
        }
    }
}

/** "Cost": the most the signed bounds authorise, and the signatures collected. */
@Composable
private fun IntentCost(intent: MultisigIntent) {
    val skin = LocalSkin.current
    Eyebrow(MultisigCopy.cardCost)
    Column(
        Modifier
            .fillMaxWidth()
            .background(skin.panel, RoundedCornerShape(BrambleRadius.lg))
            .padding(BrambleSpace.lg),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
    ) {
        intent.maxFee?.let { Fact(MultisigTxText.MAX_FEE, it.display) }
        Fact(MultisigTxText.SIGNATURES, MultisigTxText.signatureCount(intent))
    }
}

/** The note, the signer choice, the one action, and the package copy. */
@Composable
private fun IntentActions(
    store: WalletStore,
    intent: MultisigIntent,
    busy: Boolean,
    facts: CardFacts,
    calls: CardCalls,
) {
    val (changed, run) = calls
    var signer by remember { mutableStateOf<String?>(null) }
    val open = LocalMultisigOpen.current
    val available = availableSigners(intent, store.records)
    val chosen = available.firstOrNull { it.id == signer } ?: available.firstOrNull()
    val (action, note) =
        MultisigTxText.action(
            intent,
            available.isNotEmpty(),
            holdsSigner(intent, store.records),
            facts.fresh,
            facts.hasReplacement,
            facts.isReplacement,
        )
    note?.let { Caption(it) }
    if (action == IntentAction.SIGN && available.size > 1) SignerChoice(available, chosen?.id) { signer = it }
    val submit = { run { MultisigTxText.submitted(store.coordination.submit(intent)) } }
    when (action) {
        IntentAction.SIGN -> {
            PillButton(MultisigTxText.SIGN, busy = busy, enabled = chosen != null) {
                chosen?.let { account ->
                    run {
                        store.coordination
                            .signWith(intent, account)
                            ?.also(changed)
                            ?.let(MultisigTxText::signed)
                    }
                }
            }
        }

        IntentAction.SUBMIT -> {
            PillButton(MultisigTxText.SUBMIT, busy = busy, onClick = submit)
        }

        IntentAction.UPDATE_FEE -> {
            UpdateFeeButtons(store, intent, busy, facts.hasReplacement, calls)
        }

        IntentAction.REVIEW_SIGNERS -> {
            PillButton(MultisigCopy.actionReviewSigners, kind = PillKind.SECONDARY) {
                open(MultisigFlow.Signers(intent.multisigId))
            }
        }

        IntentAction.COPY_PACKAGE, IntentAction.NONE -> {}
    }
    if (intent.state in listOf(IntentState.COLLECTING, IntentState.READY)) {
        CopyPackage(store, intent, primary = action == IntentAction.COPY_PACKAGE)
    }
}

/** "Signer in this wallet": which of several eligible accounts signs. */
@Composable
private fun SignerChoice(
    available: List<AccountRecord>,
    chosen: String?,
    choose: (String) -> Unit,
) {
    Eyebrow(MultisigTxText.SIGNER_SELECT)
    MenuGroup {
        available.forEachIndexed { index, account ->
            if (index > 0) MenuDivider()
            MenuRow(BrambleIconName.USER, account.displayName, selected = account.id == chosen) { choose(account.id) }
        }
    }
}

/** "Copy transaction package": the public package a co-signer imports. */
@Composable
private fun CopyPackage(
    store: WalletStore,
    intent: MultisigIntent,
    primary: Boolean,
) {
    val context = LocalContext.current
    PillButton(MultisigTxText.COPY_PACKAGE, kind = if (primary) PillKind.PRIMARY else PillKind.SECONDARY) {
        if (AddressClipboard.copy(context, intent.`package`, store.appScope)) store.showNotice("Copied")
    }
}

/** "Technical details": the hash, the sender, the chain, the nonce, the call count and each frozen call. */
@Composable
private fun IntentTechnical(
    store: WalletStore,
    intent: MultisigIntent,
    busy: Boolean,
    delete: () -> Unit,
) {
    val skin = LocalSkin.current
    var open by remember { mutableStateOf(false) }
    var confirmingDelete by remember(intent.id) { mutableStateOf(false) }
    Disclosure(MultisigTxText.TECHNICAL, open, { open = !open }) {
        Fact(MultisigTxText.HASH, shortAddress(intent.transactionHash))
        Row {
            Fact(MultisigCopy.technicalSender, shortAddress(intent.sender), Modifier.weight(1f))
            CopyButton(store, intent.sender, MultisigCopy.technicalCopySender)
        }
        snapshotClassHash(intent)?.let { classHash ->
            Row {
                Fact(MultisigCopy.technicalClassHash, shortAddress(classHash), Modifier.weight(1f))
                CopyButton(store, classHash, MultisigCopy.technicalCopyClassHash)
            }
        }
        chainId(store, intent)?.let { Fact(MultisigCopy.technicalChainId, it) }
        Fact(MultisigTxText.NONCE, intent.nonce)
        Fact(MultisigCopy.technicalCalls, intent.calls.size.toString())
        intent.calls.forEachIndexed { index, call ->
            Text(
                "Call ${index + 1} · ${call.entrypoint}",
                color = skin.text,
                style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
            )
            Caption("Contract · ${call.contractAddress}")
            Caption("Calldata · ${call.calldata.joinToString(" ").ifEmpty { "none" }}")
        }
        val change = intent.change
        val next = intent.nextConfig
        if (change != null && next != null) {
            val current =
                store.coordination.multisigs
                    .firstOrNull { it.id == intent.multisigId }
                    ?.signerPublicKeys
                    .orEmpty()
            SignerChangeSection(store, intent, change, next, current)
        }
        if (intent.state != IntentState.SUBMITTED) {
            DeleteIntentButton(confirmingDelete, busy) {
                if (confirmingDelete) delete() else confirmingDelete = true
            }
        }
    }
}

/** A label and its value on one line. */
@Composable
private fun Fact(
    label: String,
    value: String,
    modifier: Modifier = Modifier.fillMaxWidth(),
) {
    val skin = LocalSkin.current
    Row(modifier, horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, color = skin.muted, style = textStyle(BrambleTypeScale.caption))
        Text(value, color = skin.text, style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold))
    }
}

/** The multisig's chain: the core freezes every intent against its network's verified chain id. */
private fun chainId(
    store: WalletStore,
    intent: MultisigIntent,
): String? {
    val network =
        store.coordination.multisigs
            .firstOrNull { it.id == intent.multisigId }
            ?.network
    return supportedNetworks().firstOrNull { it.network == network }?.chainId
}

/** Pushes a multisig screen onto the stack hosting the card; outside one there is nowhere to go. */
internal val LocalMultisigOpen = staticCompositionLocalOf<(MultisigFlow) -> Unit> { {} }

/**
 * The intent card's review (`multisigIntentReview`, the extension's `intentCard`): each frozen
 * call's summary and flags under the person's [tokens], and whether a fresh read of the
 * multisig's authority still holds the intent's signers. Null when the core refuses (a locked
 * wallet, an intent gone); an unreachable chain comes back with `hasFreshAuthority` false. Either
 * way the card offers neither Sign nor Submit.
 */
suspend fun CoordinationStore.review(
    intent: MultisigIntent,
    tokens: TokenPreferences,
): MultisigIntentReview? =
    try {
        val read = readAuthority(intent.sender, network(), chainPost)
        work { core.multisigIntentReview(intent.id, tokens, read) }
    } catch (cancelled: CancellationException) {
        // The card moved to a newer intent: its effect reads that one instead.
        throw cancelled
    } catch (ignored: Exception) {
        null
    }
