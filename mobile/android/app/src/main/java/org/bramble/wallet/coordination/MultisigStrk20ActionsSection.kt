package org.bramble.wallet.coordination

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.bramble.core.NetworkInfo
import org.bramble.core.PrivacyReading
import org.bramble.core.Strk20CallSetKind
import org.bramble.core.Strk20CallSetOffer
import org.bramble.core.Strk20CallSetReview
import org.bramble.core.Strk20SpendKind
import org.bramble.core.Strk20SpendReview
import org.bramble.core.TokenConfig
import org.bramble.core.formatTokenAmount
import org.bramble.wallet.design.BrambleField
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.Eyebrow
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.MenuDivider
import org.bramble.wallet.design.MenuGroup
import org.bramble.wallet.design.MenuRow
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.SecretKind
import org.bramble.wallet.design.StatusLine
import org.bramble.wallet.design.StatusTone
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.privacy.SpendReviewCard
import org.bramble.wallet.send.SendCopy

/**
 * The private-balance section's actions while the key is held (`multisig-strk20-key-view.ts`), twin
 * of the iOS `MultisigStrk20ActionsView`: Register, or Deposit, Transfer and Withdraw; their form
 * (token, amount, a recipient for a send or an unshield); a send's or unshield's review before it is
 * signed; the CallSet cards with Sign, Share, Continue, Send and Refresh; co-owners' relay invites
 * with Sign and Share; "Unlock anyway" after an unknown relay outcome; and the last action's line.
 * [model] decides; this only draws.
 */
@Composable
internal fun MultisigStrk20ActionsSection(
    model: MultisigStrk20Actions,
    reading: PrivacyReading,
    address: String,
    scope: CoroutineScope,
) {
    val capabilities = PrivacyWrites.capabilities
    val tokens = model.tokens
    var form by remember { mutableStateOf<Strk20CallSetKind?>(null) }
    // A review left open when the screen goes is closed, as the iOS model's cancel closes it.
    DisposableEffect(model) { onDispose { model.discardSpend() } }
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        Entries(model, strk20Entries(reading, capabilities, model.cards), scope) { kind ->
            model.discardSpend()
            form = kind
        }
        val draft = model.spend
        val opened = form
        if (draft != null) {
            SpendReview(model, draft.first, address, scope)
        } else if (opened != null && model.cards.all { it.submitted || it.kind != opened }) {
            // The form goes with its entry, so a listed CallSet cannot be sent a second time.
            // Keyed by kind, so a newly opened form starts empty (an unshield on this multisig).
            key(opened) { ActionForm(model, opened, tokens, address, scope) }
        }
        model.cards.forEach { card ->
            Card(model, card, address, tokens, scope)
        }
        model.invites.forEach { InviteCard(model, it, strk20InvitesWrite(capabilities), scope) }
        StatusLine(model.result, if (model.failed) StatusTone.DANGER else StatusTone.MUTED)
        if (model.unlockOffered) Unlock(model, scope)
    }
}

/** The action row: Register runs at once; Deposit, Transfer and Withdraw open their form ([open]). */
@Composable
private fun Entries(
    model: MultisigStrk20Actions,
    entries: List<Strk20Busy>,
    scope: CoroutineScope,
    open: (Strk20CallSetKind) -> Unit,
) {
    if (entries.isEmpty()) return
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        entries.forEach { entry ->
            val (label, kind) =
                when (entry) {
                    Strk20Busy.Register -> MultisigSetupCopy.strk20Register to null
                    Strk20Busy.Transfer -> MultisigSetupCopy.strk20Transfer to Strk20CallSetKind.TRANSFER
                    Strk20Busy.Withdraw -> MultisigSetupCopy.strk20Withdraw to Strk20CallSetKind.WITHDRAW
                    else -> MultisigSetupCopy.strk20Deposit to Strk20CallSetKind.DEPOSIT
                }
            PillButton(
                label,
                Modifier.weight(1f),
                PillKind.SECONDARY,
                busy = entry == Strk20Busy.Register && model.busy == entry,
                enabled = model.busy == null,
            ) {
                if (kind == null) scope.launch { model.register() } else open(kind)
            }
        }
    }
}

/** A send's or unshield's frozen review, the single-signer card with Sign for its confirm. */
@Composable
private fun SpendReview(
    model: MultisigStrk20Actions,
    review: Strk20SpendReview,
    address: String,
    scope: CoroutineScope,
) = SpendReviewCard(
    review,
    address,
    review.kind == Strk20SpendKind.UNSHIELD && MultisigStrk20CardText.same(review.recipient, address),
    edit = model::discardSpend,
    confirmLabel = MultisigSetupCopy.reviewStrk20Sign,
) { if (model.busy == null) scope.launch { model.confirmSpend() } }

/**
 * The extension's form: a tracked token, the amount in token units, a recipient for a send or an
 * unshield, then Continue (a deposit) or Review (a send or an unshield, reviewed first).
 */
@Composable
private fun ActionForm(
    model: MultisigStrk20Actions,
    kind: Strk20CallSetKind,
    tokens: List<TokenConfig>,
    address: String,
    scope: CoroutineScope,
) {
    var recipient by remember { mutableStateOf(if (kind == Strk20CallSetKind.WITHDRAW) address else "") }
    var tokenId by remember { mutableStateOf<String?>(null) }
    var amount by remember { mutableStateOf("") }
    val selected = tokenId ?: tokens.firstOrNull()?.id
    val token = tokens.firstOrNull { it.id == selected }
    val deposit = kind == Strk20CallSetKind.DEPOSIT
    TokenMenu(tokens, selected) { tokenId = it }
    BrambleField(
        MultisigSetupCopy.proposeAmount,
        "0",
        amount,
        { amount = it.replace(',', '.') },
        kind = SecretKind.AMOUNT,
    )
    if (!deposit) BrambleField(MultisigSetupCopy.proposeTo, "0x…", recipient, { recipient = it })
    val filled = token != null && amount.isNotBlank() && (deposit || recipient.isNotBlank())
    PillButton(
        formAction(kind),
        kind = PillKind.SECONDARY,
        busy = model.busy in setOf(Strk20Busy.Deposit, Strk20Busy.Transfer, Strk20Busy.Withdraw),
        enabled = model.busy == null && filled,
    ) {
        token?.let {
            scope.launch {
                if (deposit) model.deposit(it.address, amount) else model.review(kind, it.address, amount, recipient)
            }
        }
    }
}

/** The form's tracked tokens, [selected] ticked. */
@Composable
private fun TokenMenu(
    tokens: List<TokenConfig>,
    selected: String?,
    pick: (String) -> Unit,
) {
    Eyebrow(MultisigSetupCopy.strk20Token)
    MenuGroup {
        tokens.forEachIndexed { index, each ->
            if (index > 0) MenuDivider()
            MenuRow(null, each.symbol, selected = each.id == selected) { pick(each.id) }
        }
    }
}

/** The form's control: Continue for a deposit, else the single-signer Review of its kind. */
private fun formAction(kind: Strk20CallSetKind): String =
    when (kind) {
        Strk20CallSetKind.DEPOSIT -> MultisigSetupCopy.strk20Continue
        Strk20CallSetKind.WITHDRAW -> PrivacyCopy.unshieldReview
        else -> SendCopy.reviewLabel
    }

/** "Unlock anyway" after an unknown relay outcome: the extension's risk, then the control. */
@Composable
private fun Unlock(
    model: MultisigStrk20Actions,
    scope: CoroutineScope,
) {
    val skin = LocalSkin.current
    Text(
        PrivacyCopy.unlockRiskTitle,
        color = skin.text,
        style = textStyle(BrambleTypeScale.body, BrambleWeight.bold),
    )
    Caption(PrivacyCopy.unlockRisk)
    PillButton(
        PrivacyCopy.unlockConfirm,
        kind = PillKind.DANGER,
        busy = model.busy == Strk20Busy.Unlock,
        enabled = model.busy == null,
    ) { scope.launch { model.unlockAnyway() } }
}

/** One CallSet as the extension's card shows it: the facts the digest covers (a relay's fee included). */
@Composable
private fun Card(
    model: MultisigStrk20Actions,
    card: Strk20CallSetReview,
    address: String,
    tokens: List<TokenConfig>,
    scope: CoroutineScope,
) {
    val skin = LocalSkin.current
    Column(
        Modifier
            .fillMaxWidth()
            .background(skin.sunken, RoundedCornerShape(BrambleRadius.md))
            .padding(BrambleSpace.md),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
    ) {
        Text(
            MultisigStrk20CardText.title(card),
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
        )
        MultisigStrk20CardText.lines(card, model.network, tokens, address).forEach { Caption(it) }
        // A co-owner signs only what the card shows; without its action and change lines there is
        // nothing to read.
        val reviewed =
            MultisigStrk20CardText.action(card, tokens, address) != null &&
                null !in MultisigStrk20CardText.change(card, tokens)
        // Discard only forgets this device's copy, so it stays when the write controls are withheld.
        CardControl(model, card, strk20Writes(card, PrivacyWrites.capabilities, tokens), reviewed, scope)
    }
}

@Composable
private fun CardControl(
    model: MultisigStrk20Actions,
    card: Strk20CallSetReview,
    writes: Boolean,
    reviewed: Boolean,
    scope: CoroutineScope,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        if (writes) WriteControls(model, card, reviewed, scope)
        if (strk20Discards(card, model.live)) {
            PillButton(
                MultisigSetupCopy.strk20Discard,
                Modifier.weight(1f),
                PillKind.GHOST,
                enabled = model.busy == null,
            ) { scope.launch { model.discard(card) } }
        }
    }
}

/** A card's Continue, Sign, Share, Send and Refresh: the controls that need the write capability. */
@Composable
private fun RowScope.WriteControls(
    model: MultisigStrk20Actions,
    card: Strk20CallSetReview,
    reviewed: Boolean,
    scope: CoroutineScope,
) {
    val busy = model.busy == Strk20Busy.Card(card.id)
    val enabled = model.busy == null
    val control: Triple<String, BrambleIconName?, suspend () -> Unit>? =
        when {
            strk20Continues(card, model.live) -> {
                Triple(MultisigSetupCopy.strk20Continue, null) { model.resume(card) }
            }

            card.offer == Strk20CallSetOffer.SIGN && reviewed -> {
                Triple(MultisigSetupCopy.reviewStrk20Sign, null) { model.sign(card) }
            }

            card.offer == Strk20CallSetOffer.SHARE -> {
                Triple(MultisigSetupCopy.strk20Share, BrambleIconName.SEND) { model.share(card) }
            }

            card.offer == Strk20CallSetOffer.SEND && !card.submitted -> {
                Triple(MultisigSetupCopy.homeSend, BrambleIconName.SEND) { model.send(card) }
            }

            else -> {
                null
            }
        }
    control?.let { (label, icon, act) ->
        PillButton(label, Modifier.weight(1f), PillKind.SECONDARY, icon, busy, enabled) {
            scope.launch { act() }
        }
    }
    // ponytail: Refresh only for a relay; an account proof's expiry (wallet-core #366) has no line yet.
    if (card.refresh && !card.submitted && strk20Relayed(card.kind)) {
        PillButton(
            MultisigSetupCopy.strk20Refresh,
            Modifier.weight(1f),
            PillKind.GHOST,
            BrambleIconName.REFRESH,
            enabled = enabled,
        ) {
            scope.launch { model.refresh(card) }
        }
    }
}

/**
 * A CallSet card's words: the extension's `reviewMultisigStrk20Calls` (`privacy/multisig/call-review.ts`,
 * `review-scope.ts`), decoded by the core from what the digest covers, never a sender's label; a
 * proved relay before Send reads as the extension's `reviewMultisigStrk20Relay`.
 */
internal object MultisigStrk20CardText {
    private const val FELT_DIGITS = 64
    private const val VALUE = "value"
    private const val RECIPIENT = "recipient"

    /** "Privacy pool · compile_actions", or "· apply_actions" for a proved relay (offer Send). */
    fun title(card: Strk20CallSetReview): String =
        if (card.offer == Strk20CallSetOffer.SEND) {
            MultisigSetupCopy.reviewStrk20RelayTitle
        } else {
            MultisigSetupCopy.reviewStrk20Title
        }

    /**
     * A relayed send or unshield's fee as the card shows it: the fee withdrawal the CallSet also signs
     * ("Withdraw 6 STRK to 0x…", as the extension decodes it from the calls), or "Relay fee 6 STRK" on
     * a proved relay. Null without fee facts or for a token [tokens] does not track.
     */
    fun fee(
        card: Strk20CallSetReview,
        tokens: List<TokenConfig>,
    ): String? {
        val value = amount(card.feeAmount, card.feeTokenAddress, tokens)
        val recipient = card.feeRecipient
        if (value == null || recipient == null) return null
        // The relay line has no recipient placeholder, so filling one is a no-op there.
        val template =
            if (card.offer == Strk20CallSetOffer.SEND) {
                MultisigSetupCopy.reviewStrk20RelayFee
            } else {
                MultisigSetupCopy.reviewStrk20Withdraw
            }
        return IntentCardText.fill(template, VALUE to value, RECIPIENT to padded(recipient))
    }

    /**
     * The generated `reviewStrk20*` lines filled in: account, network, [action], its [change], then a
     * relay's [fee].
     */
    fun lines(
        card: Strk20CallSetReview,
        network: NetworkInfo,
        tokens: List<TokenConfig>,
        address: String,
    ): List<String> =
        listOfNotNull(
            IntentCardText.fill(MultisigSetupCopy.reviewStrk20Account, "account" to padded(address)),
            IntentCardText.fill(MultisigSetupCopy.reviewStrk20Network, "network" to network.name),
            action(card, tokens, address),
        ) +
            (change(card, tokens) + fee(card, tokens)?.takeIf { strk20Relayed(card.kind) }).filterNotNull()

    /**
     * One "Keep {value} in this multisig" per note the CallSet returns to the multisig, in the core's
     * order; null for one that does not decode (a token this wallet does not track).
     */
    fun change(
        card: Strk20CallSetReview,
        tokens: List<TokenConfig>,
    ): List<String?> =
        card.change.map { note ->
            amount(note.amount, note.tokenAddress, tokens)?.let {
                IntentCardText.fill(MultisigSetupCopy.reviewStrk20Keep, VALUE to it)
            }
        }

    /** The action line; null when its token or recipient does not decode, as the extension refuses it. */
    fun action(
        card: Strk20CallSetReview,
        tokens: List<TokenConfig>,
        address: String,
    ): String? {
        val value = amount(card.amount, card.tokenAddress, tokens)
        // The proved relay's review names any send's recipient (`reviewMultisigStrk20Relay`).
        val relayedSend = card.kind == Strk20CallSetKind.TRANSFER && card.offer == Strk20CallSetOffer.SEND
        val toSelf = card.recipient?.let { same(it, address) && !relayedSend }
        val template =
            when (card.kind) {
                Strk20CallSetKind.REGISTER -> {
                    MultisigSetupCopy.reviewStrk20Register
                }

                Strk20CallSetKind.DEPOSIT -> {
                    MultisigSetupCopy.reviewStrk20Deposit
                }

                Strk20CallSetKind.WITHDRAW -> {
                    toSelf?.let {
                        pick(it, MultisigSetupCopy.reviewStrk20WithdrawHere, MultisigSetupCopy.reviewStrk20Withdraw)
                    }
                }

                Strk20CallSetKind.TRANSFER -> {
                    toSelf?.let {
                        pick(it, MultisigSetupCopy.reviewStrk20Keep, MultisigSetupCopy.reviewStrk20Send)
                    }
                }
            }
        return template
            ?.takeIf { card.kind == Strk20CallSetKind.REGISTER || value != null }
            ?.let {
                IntentCardText.fill(
                    it,
                    VALUE to value.orEmpty(),
                    RECIPIENT to card.recipient?.let(::padded).orEmpty(),
                )
            }
    }

    private fun pick(
        toSelf: Boolean,
        here: String,
        there: String,
    ) = if (toSelf) here else there

    /** `1.5 STRK` in the token's own decimals; null for a token [tokens] does not track. */
    private fun amount(
        raw: String?,
        address: String?,
        tokens: List<TokenConfig>,
    ): String? {
        val token = token(address, tokens)
        val text =
            token?.let { known ->
                raw?.let { units ->
                    runCatching { formatTokenAmount(units, known.decimals, known.decimals) }.getOrNull()
                }
            }
        return text?.let { "$it ${token.symbol}" }
    }

    /** The tracked token at [address]: what a card's amount and its review again are read in. */
    fun token(
        address: String?,
        tokens: List<TokenConfig>,
    ): TokenConfig? = address?.let { tokens.firstOrNull { token -> same(token.address, it) } }

    /** `addressText`: the felt at its full 64-digit width. */
    fun padded(felt: String): String = "0x" + felt.lowercase().removePrefix("0x").padStart(FELT_DIGITS, '0')

    fun same(
        lhs: String,
        rhs: String,
    ) = padded(lhs) == padded(rhs)
}
