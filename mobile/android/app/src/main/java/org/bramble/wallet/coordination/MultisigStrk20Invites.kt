package org.bramble.wallet.coordination

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.bramble.core.MultisigAuthorityRead
import org.bramble.core.NostrPublishPlan
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.Strk20CallSetOffer
import org.bramble.core.Strk20RelayInviteReview
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.PillButton
import org.bramble.wallet.design.PillKind
import org.bramble.wallet.design.textStyle

// A co-owner's relay invite, twin of the iOS `MultisigStrk20Actions+Invites.swift` (the extension's
// invite card, `multisig-strk20-relay.ts`; wallet-core `privacy/callsets/relay_round.rs`): the
// typed-data round of a relay that asks the multisig for public token approvals. Another co-owner's
// wallet prepares it; this wallet only reviews, signs and shares it back. The coordination sync
// imports a `kind: "relay"` package from a saved current co-signer; the core binds it to the live
// signer set, decodes its review ("Token approval", the account, network, each approval and the
// relayer, never the sender's label) and drops one whose window closed, so a reload no longer lists
// it. See mobile/docs/privacy-writes.md §12.4.

/** Whether this build offers an invite's Sign and Share: wallet-core maps both to `canShield` (#361). */
internal fun strk20InvitesWrite(capabilities: PrivacyCapabilities): Boolean = capabilities.canShield

private fun nowSeconds(): ULong = (System.currentTimeMillis() / MILLIS_PER_SECOND).toULong()

/** Reads the invites under [read]; a failed read leaves none listed, so nothing can be signed. */
internal suspend fun MultisigStrk20Actions.loadInvites(read: MultisigAuthorityRead) {
    val tokens = preferences()
    invites =
        runCatching { work { core.multisigStrk20RelayInvites(multisigId, read, tokens, nowSeconds()) } }
            .getOrDefault(emptyList())
}

/** An invite's Sign: this wallet's fragment over the hash the core recomputes from the typed data. */
suspend fun MultisigStrk20Actions.sign(invite: Strk20RelayInviteReview) =
    run(Strk20Busy.Card(invite.id)) {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        val tokens = preferences()
        val signed =
            firstSigner(signers()) { signer ->
                core.signMultisigStrk20Relay(invite.id, signer, read, tokens, nowSeconds())
            }
        strk20SignedLine(signed.signed, signed.threshold)
    }

/**
 * An invite's Share: the typed data, its hash and the fragments, wrapped for the saved co-signers
 * and published as a CallSet's share is.
 */
suspend fun MultisigStrk20Actions.share(invite: Strk20RelayInviteReview) =
    run(Strk20Busy.Card(invite.id)) {
        val read = multisigStrk20Authority(coordination, network, multisigId)
        publishShare { now -> core.shareMultisigStrk20Relay(invite.id, read, now) }
    }

/** "You signed. Waiting for co-owners." below the threshold, else "You signed." */
internal fun strk20SignedLine(
    signed: UInt,
    threshold: UInt,
): String = if (signed < threshold) MultisigSetupCopy.strk20SignedWaiting else MultisigSetupCopy.strk20Signed

/**
 * Publishes the wraps [plan] builds at the current Unix second, held as the store's `shareJob`
 * so a lock cancels it, and reads the result as the extension's CallSet share does.
 */
internal suspend fun MultisigStrk20Actions.publishShare(plan: (ULong) -> NostrPublishPlan): String {
    val now = (System.currentTimeMillis() / MILLIS_PER_SECOND).toULong()
    return coroutineScope {
        val job =
            async(Dispatchers.IO) {
                val wraps = plan(now)
                publish(wraps, core.relayPolicy())
                wraps.outcome()
            }
        coordination.shareJob = job
        try {
            val outcome = job.await()
            strk20Shared(outcome.recipients, outcome.totalRecipients)
        } finally {
            if (coordination.shareJob === job) coordination.shareJob = null
        }
    }
}

/**
 * A co-owner's relay invite: the core's decoded title and lines (the extension's typed-data review),
 * then Sign or Share. Nothing draws when there are none.
 */
@Composable
internal fun InviteCard(
    model: MultisigStrk20Actions,
    invite: Strk20RelayInviteReview,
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
        Text(invite.title, color = skin.text, style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold))
        invite.lines.forEach { Caption(it) }
        if (canWrite) InviteControl(model, invite, scope)
    }
}

/** An invite's Sign, or Share once this wallet's signers have signed or the threshold is met. */
@Composable
private fun InviteControl(
    model: MultisigStrk20Actions,
    invite: Strk20RelayInviteReview,
    scope: CoroutineScope,
) {
    val signs = invite.offer == Strk20CallSetOffer.SIGN
    PillButton(
        if (signs) MultisigSetupCopy.reviewStrk20Sign else MultisigSetupCopy.strk20Share,
        Modifier.fillMaxWidth(),
        PillKind.SECONDARY,
        if (signs) null else BrambleIconName.SEND,
        model.busy == Strk20Busy.Card(invite.id),
        model.busy == null,
    ) {
        scope.launch { if (signs) model.sign(invite) else model.share(invite) }
    }
}
