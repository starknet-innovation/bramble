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
    val idle = model.busy == null
    Column(verticalArrangement = Arrangement.spacedBy(BrambleSpace.md)) {
        val entries = strk20Entries(reading, capabilities)
        if (entries.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm)) {
                entries.forEach { entry ->
                    if (entry == Strk20Busy.Register) {
                        PillButton(
                            MultisigSetupCopy.strk20Register,
                            Modifier.weight(1f),
                            PillKind.SECONDARY,
                            busy =
                                model.busy == entry,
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
                        ) {
                            depositing = true
                        }
                    }
                }
            }
        }
        if (depositing) DepositForm(model, tokens, scope)
        val canWrite = capabilities.canRegister || capabilities.canShield
        model.cards.forEach { card -> Card(model, card, address, canWrite, scope) }
        StatusLine(model.result, if (model.failed) StatusTone.DANGER else StatusTone.MUTED)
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
        if (canWrite) CardControl(model, card, scope)
    }
}

@Composable
private fun CardControl(
    model: MultisigStrk20Actions,
    card: Strk20CallSetReview,
    scope: CoroutineScope,
) {
    val busy = model.busy == Strk20Busy.Card(card.id)
    val enabled = model.busy == null
    when {
        strk20Continues(card) -> {
            PillButton(
                MultisigSetupCopy.strk20Continue,
                kind = PillKind.SECONDARY,
                busy = busy,
                enabled = enabled,
            ) {
                scope.launch { model.resume(card) }
            }
        }

        card.offer == Strk20CallSetOffer.SIGN -> {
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
    const val TITLE = "Privacy pool · compile_actions"
    private const val FELT_DIGITS = 64

    fun lines(
        card: Strk20CallSetReview,
        network: NetworkInfo,
        address: String,
    ): List<String> {
        val value = amount(card, network)
        val recipient = card.recipient
        val action =
            when (card.kind) {
                Strk20CallSetKind.REGISTER -> {
                    "Register this multisig's private balance"
                }

                Strk20CallSetKind.DEPOSIT -> {
                    value?.let { "Deposit $it" }
                }

                Strk20CallSetKind.WITHDRAW -> {
                    if (value == null || recipient == null) null else "Withdraw $value to ${party(recipient, address)}"
                }

                Strk20CallSetKind.TRANSFER -> {
                    when {
                        value == null || recipient == null -> null
                        same(recipient, address) -> "Keep $value in this multisig"
                        else -> "Send $value to ${padded(recipient)}"
                    }
                }
            }
        return listOfNotNull("Account ${padded(address)}", "Network ${network.name}", action)
    }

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

    private fun party(
        recipient: String,
        address: String,
    ) = if (same(recipient, address)) "this multisig" else padded(recipient)

    /** `addressText`: the felt at its full 64-digit width. */
    fun padded(felt: String): String = "0x" + felt.lowercase().removePrefix("0x").padStart(FELT_DIGITS, '0')

    private fun same(
        lhs: String,
        rhs: String,
    ) = padded(lhs) == padded(rhs)
}
