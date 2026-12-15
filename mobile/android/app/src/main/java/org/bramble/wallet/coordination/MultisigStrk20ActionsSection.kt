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
import androidx.compose.runtime.getValue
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
import org.bramble.wallet.privacy.PrivacyWrites

/**
 * The private-balance section's actions while the key is held (`multisig-strk20-key-view.ts`), twin
 * of the iOS `MultisigStrk20ActionsView`: Register or Deposit, Deposit's form (token, amount,
 * Continue), the CallSet cards with Sign, Share or Continue, and the last action's line. [model]
 * decides; this only draws.
 */
@Composable
internal fun MultisigStrk20ActionsSection(
    model: MultisigStrk20Actions,
    reading: PrivacyReading,
    address: String,
    tokens: List<TokenConfig>,
    scope: CoroutineScope,
) {
    val capabilities = PrivacyWrites.capabilities
    var depositing by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        val entries = strk20Entries(reading, capabilities, model.cards)
        Entries(model, entries, scope) { depositing = true }
        // The form goes with its entry, so a listed deposit cannot be sent a second time.
        if (depositing && Strk20Busy.Deposit in entries) DepositForm(model, tokens, scope)
        model.cards.forEach { card -> Card(model, card, address, strk20Writes(card.kind, capabilities), scope) }
        StatusLine(model.result, if (model.failed) StatusTone.DANGER else StatusTone.MUTED)
    }
}

/** The action row: Register runs at once, Deposit opens its form ([deposit]). */
@Composable
private fun Entries(
    model: MultisigStrk20Actions,
    entries: List<Strk20Busy>,
    scope: CoroutineScope,
    deposit: () -> Unit,
) {
    if (entries.isEmpty()) return
    val idle = model.busy == null
    Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
        entries.forEach { entry ->
            if (entry == Strk20Busy.Register) {
                PillButton(
                    MultisigSetupCopy.strk20Register,
                    Modifier.weight(1f),
                    PillKind.SECONDARY,
                    busy = model.busy == entry,
                    enabled = idle,
                ) {
                    scope.launch { model.register() }
                }
            } else {
                PillButton(
                    MultisigSetupCopy.strk20Deposit,
                    Modifier.weight(1f),
                    PillKind.SECONDARY,
                    enabled = idle,
                    onClick = deposit,
                )
            }
        }
    }
}

@Composable
private fun DepositForm(
    model: MultisigStrk20Actions,
    tokens: List<TokenConfig>,
    scope: CoroutineScope,
) {
    var tokenId by remember { mutableStateOf<String?>(null) }
    var amount by remember { mutableStateOf("") }
    val selected = tokenId ?: tokens.firstOrNull()?.id
    val token = tokens.firstOrNull { it.id == selected }
    Eyebrow(MultisigSetupCopy.strk20Token)
    MenuGroup {
        tokens.forEachIndexed { index, each ->
            if (index > 0) MenuDivider()
            MenuRow(null, each.symbol, selected = each.id == selected) { tokenId = each.id }
        }
    }
    BrambleField(
        MultisigSetupCopy.proposeAmount,
        "0",
        amount,
        { amount = it.replace(',', '.') },
        kind = SecretKind.AMOUNT,
    )
    PillButton(
        MultisigSetupCopy.strk20Continue,
        kind = PillKind.SECONDARY,
        busy = model.busy == Strk20Busy.Deposit,
        enabled = model.busy == null && token != null && amount.isNotBlank(),
    ) {
        token?.let { scope.launch { model.deposit(it.address, amount) } }
    }
}

/** One CallSet as the extension's card shows it; a relayed send's Send is not offered here. */
@Composable
private fun Card(
    model: MultisigStrk20Actions,
    card: Strk20CallSetReview,
    address: String,
    canWrite: Boolean,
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
            MultisigStrk20CardText.TITLE,
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
        )
        MultisigStrk20CardText.lines(card, model.network, address).forEach { Caption(it) }
        // A co-owner signs only what the card shows; without its action line there is nothing to read.
        val reviewed = MultisigStrk20CardText.action(card, model.network, address) != null
        if (canWrite) CardControl(model, card, reviewed, scope)
    }
}

@Composable
private fun CardControl(
    model: MultisigStrk20Actions,
    card: Strk20CallSetReview,
    reviewed: Boolean,
    scope: CoroutineScope,
) {
    val busy = model.busy == Strk20Busy.Card(card.id)
    val enabled = model.busy == null
    when {
        strk20Continues(card, model.proposed) -> {
            PillButton(
                MultisigSetupCopy.strk20Continue,
                kind = PillKind.SECONDARY,
                busy = busy,
                enabled = enabled,
            ) {
                scope.launch { model.resume(card) }
            }
        }

        card.offer == Strk20CallSetOffer.SIGN && reviewed -> {
            PillButton(
                MultisigSetupCopy.reviewStrk20Sign,
                kind = PillKind.SECONDARY,
                busy = busy,
                enabled = enabled,
            ) {
                scope.launch { model.sign(card) }
            }
        }

        card.offer == Strk20CallSetOffer.SHARE -> {
            PillButton(
                MultisigSetupCopy.strk20Share,
                kind = PillKind.SECONDARY,
                icon = BrambleIconName.SEND,
                busy = busy,
                enabled = enabled,
            ) {
                scope.launch { model.share(card) }
            }
        }

        else -> {}
    }
}

/**
 * A CallSet card's words: the extension's `reviewMultisigStrk20Calls` (`privacy/multisig/call-review.ts`,
 * `review-scope.ts`), decoded by the core from what the digest covers, never a sender's label.
 */
internal object MultisigStrk20CardText {
    const val TITLE = MultisigSetupCopy.reviewStrk20Title
    private const val FELT_DIGITS = 64

    /** The generated `reviewStrk20*` lines with their placeholders filled: account, network, [action]. */
    fun lines(
        card: Strk20CallSetReview,
        network: NetworkInfo,
        address: String,
    ): List<String> =
        listOfNotNull(
            IntentCardText.fill(MultisigSetupCopy.reviewStrk20Account, "account" to padded(address)),
            IntentCardText.fill(MultisigSetupCopy.reviewStrk20Network, "network" to network.name),
            action(card, network, address),
        )

    /** The action line; null when its token or recipient does not decode, as the extension refuses it. */
    fun action(
        card: Strk20CallSetReview,
        network: NetworkInfo,
        address: String,
    ): String? {
        val value = amount(card, network)
        val toSelf = card.recipient?.let { same(it, address) }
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
                    "value" to value.orEmpty(),
                    "recipient" to card.recipient?.let(::padded).orEmpty(),
                )
            }
    }

    private fun pick(
        toSelf: Boolean,
        here: String,
        there: String,
    ) = if (toSelf) here else there

    /** `1.5 STRK` in the token's own decimals; null for a token this network does not bundle. */
    private fun amount(
        card: Strk20CallSetReview,
        network: NetworkInfo,
    ): String? {
        val token = network.tokens.firstOrNull { token -> card.tokenAddress?.let { same(token.address, it) } == true }
        val text =
            token?.let { known ->
                card.amount?.let { raw ->
                    runCatching { formatTokenAmount(raw, known.decimals, known.decimals) }.getOrNull()
                }
            }
        return text?.let { "$it ${token.symbol}" }
    }

    /** `addressText`: the felt at its full 64-digit width. */
    fun padded(felt: String): String = "0x" + felt.lowercase().removePrefix("0x").padStart(FELT_DIGITS, '0')

    private fun same(
        lhs: String,
        rhs: String,
    ) = padded(lhs) == padded(rhs)
}
