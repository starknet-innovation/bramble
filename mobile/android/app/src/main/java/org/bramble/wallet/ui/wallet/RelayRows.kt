package org.bramble.wallet.ui.wallet

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import org.bramble.core.RelaySignatureRow
import org.bramble.core.RelaySignatureStatus
import org.bramble.wallet.design.BrambleIcon
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.textStyle

/** The expansion's own fact labels (`portfolio.relay.*`). */
private const val CALLS_LABEL = "Calls"
private const val SIGNED_LABEL = "Signed"
private const val VALID_UNTIL_LABEL = "Valid until"
private const val MESSAGE_HASH_LABEL = "Message hash"

/**
 * `relaySection` (`relay-rows.ts`), port of the iOS `RelaySignatureSection`: the messages this
 * device signed for a site or relayer, above the transaction feed and never inside it, so the
 * feed's filters, search, sort, count and export never touch them. Nothing when there are none.
 * Every word on a row is the core's.
 */
@Composable
internal fun RelaySection(rows: List<RelaySignatureRow>) {
    if (rows.isEmpty()) return
    val skin = LocalSkin.current
    Column(Modifier.testTag("relay-section"), verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs)) {
        Text(
            "Signed for relay",
            color = skin.muted,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.medium),
            modifier = Modifier.semantics { heading() },
        )
        rows.forEach { RelayRow(it) }
    }
}

/**
 * `relayRow`: a disclosure whose summary is the key glyph, the site (plain text, never a link) and
 * the status, in the status hue (a used nonce settled, a live signature pending, an expired one
 * neutral). The expansion: the status note, the call count, when it was signed, its deadline, the
 * fee and the message hash, each only when the core supplies it.
 */
@Composable
private fun RelayRow(row: RelaySignatureRow) {
    val skin = LocalSkin.current
    var open by remember(row.messageHash) { mutableStateOf(false) }
    val hue =
        when (row.status) {
            RelaySignatureStatus.NONCE_USED -> skin.positive
            RelaySignatureStatus.SIGNED -> skin.warning
            RelaySignatureStatus.EXPIRED -> skin.muted
        }
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(BrambleRadius.lg))
            .testTag("relay-row-${row.messageHash}"),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .semantics {
                    contentDescription = row.label
                    stateDescription = if (open) "Expanded" else "Collapsed"
                }.clickable(
                    onClickLabel = if (open) "Hide details" else "Show details",
                    role = Role.Button,
                ) { open = !open }
                .padding(vertical = BrambleSpace.sm),
            horizontalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.clearAndSetSemantics {}) {
                BrambleIcon(BrambleIconName.KEY_ROUND, hue, BrambleLayout.detailIcon)
            }
            Text(
                row.origin,
                color = skin.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = textStyle(BrambleTypeScale.row, BrambleWeight.medium),
                modifier = Modifier.weight(1f).clearAndSetSemantics {},
            )
            Text(
                row.statusText,
                color = hue,
                maxLines = 1,
                style = textStyle(BrambleTypeScale.caption, BrambleWeight.medium),
                modifier = Modifier.clearAndSetSemantics {},
            )
            BrambleIcon(
                BrambleIconName.CHEVRON_RIGHT,
                skin.muted,
                modifier = Modifier.rotate(if (open) DISCLOSURE_OPEN_DEGREES else 0f),
            )
        }
        if (open) RelayFacts(row)
    }
}

/** The expansion's facts, in `relayRow`'s order, each only when the core supplies it. */
@Composable
private fun RelayFacts(row: RelaySignatureRow) {
    Column(
        Modifier.fillMaxWidth().padding(start = BrambleLayout.taskHairlineInset, bottom = BrambleSpace.sm),
        verticalArrangement = Arrangement.spacedBy(BrambleSpace.xs),
    ) {
        listOf(
            STATUS_LABEL to row.note,
            CALLS_LABEL to row.callCount.toString(),
            SIGNED_LABEL to row.signed,
            VALID_UNTIL_LABEL to row.validUntil,
            NETWORK_FEE_LABEL to row.fee,
        ).filter { it.second.isNotEmpty() }.forEach { (label, value) -> ActivityFact(label, value) }
        ActivityFact(MESSAGE_HASH_LABEL, row.messageHash, mono = true)
    }
}
