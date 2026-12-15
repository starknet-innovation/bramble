package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.Strk20NoticeKind

/**
 * The line on the core's close-only notice for [kind] (the extension's `strk20UnavailableCard`): the
 * core holds a shadow request it can tell will fail on this card, and Close answers the site.
 */
internal fun strk20NoticeLine(kind: Strk20NoticeKind): String =
    when (kind) {
        Strk20NoticeKind.NO_ANONYMIZER -> DappCopy.strk20ServicesUnavailableNotice
        Strk20NoticeKind.RECORD_LIMIT -> DappCopy.strk20RecordLimitNotice
    }

/**
 * What a STRK20 site card says (wallet-core v0.20.0), in the extension's words
 * (`approval-cards.ts`): [title], the approve [action], the [address] the core reviewed the
 * request for (the extension's approval context row), the summary [lines] (the core's reviewed
 * values, filled into the extension's `strk20Review.*` sentences, or for a private invoke the
 * core's exact action lines), the consequence [hint] and the fee [constraints].
 */
internal data class Strk20CardCopy(
    val title: String,
    val action: String,
    val address: String,
    val lines: List<String>,
    val hint: String?,
    val constraints: String,
)

/** Whether [kind] is a STRK20 card. */
internal fun isStrk20(kind: DappCard): Boolean =
    kind is DappCard.Strk20Register ||
        kind is DappCard.Strk20Balances ||
        kind is DappCard.Strk20ShadowCommitment ||
        kind is DappCard.Strk20Invoke

/**
 * Whether a STRK20 card is declined on arrival because it needs a write this build does not offer:
 * a registration needs `can_register`, a private invoke `can_send_privately` (its relay spends the
 * private balance). A balance disclosure and a shadow commitment write nothing on chain, so they
 * are always shown. The core still refuses Ledger and multisig accounts after approval.
 */
internal fun strk20NeedsAbsentWrite(
    kind: DappCard,
    writes: PrivacyCapabilities,
): Boolean =
    when (kind) {
        is DappCard.Strk20Register -> !writes.canRegister
        is DappCard.Strk20Invoke -> !writes.canSendPrivately
        else -> false
    }

/** The copy [kind]'s card shows for a request from [origin]; null for a card that is not STRK20. */
internal fun strk20Copy(
    kind: DappCard,
    origin: String,
): Strk20CardCopy? =
    when (kind) {
        is DappCard.Strk20Register -> {
            Strk20CardCopy(
                DappCopy.strk20RegisterTitle,
                DappCopy.strk20RegisterAction,
                kind.address,
                emptyList(),
                DappCopy.strk20RegisterHint,
                DappCopy.strk20DisclosureConstraints,
            )
        }

        is DappCard.Strk20Balances -> {
            val count = kind.tokens.size
            val summary =
                when (count) {
                    0 -> DappCopy.strk20BalancesAll
                    1 -> DappCopy.strk20BalancesOne.replace("{count}", "1")
                    else -> DappCopy.strk20BalancesMany.replace("{count}", count.toString())
                }
            Strk20CardCopy(
                DappCopy.strk20BalancesTitle,
                DappCopy.strk20BalancesAction,
                kind.address,
                listOf(summary) + kind.tokens.map { DappCopy.strk20BalancesToken.replace("{token}", it) },
                if (count == 0) DappCopy.strk20BalancesHintAll else DappCopy.strk20BalancesHintListed,
                DappCopy.strk20DisclosureConstraints,
            )
        }

        is DappCard.Strk20ShadowCommitment -> {
            Strk20CardCopy(
                DappCopy.strk20ShadowTitle,
                DappCopy.strk20ShadowAction,
                kind.address,
                listOfNotNull(
                    DappCopy.strk20ShadowCommitment.replace("{origin}", origin),
                    DappCopy.strk20ShadowLabel.replace("{label}", kind.label),
                    kind.nonce?.let { DappCopy.strk20ShadowNonce.replace("{nonce}", it) },
                    DappCopy.strk20ShadowAnonymizer.replace("{address}", kind.anonymizer),
                ),
                DappCopy.strk20ShadowHint,
                DappCopy.strk20DisclosureConstraints,
            )
        }

        is DappCard.Strk20Invoke -> {
            // A shadow invoke says who can move what its calls leave behind (Sweep, in Settings).
            val shadow = kind.shadow != null
            Strk20CardCopy(
                DappCopy.strk20InvokeTitle,
                DappCopy.strk20Approve,
                kind.address,
                kind.actions.ifEmpty { listOf(DappCopy.strk20Outcome) } +
                    listOfNotNull(DappCopy.strk20ShadowControl.takeIf { shadow }),
                null,
                DappCopy.strk20Constraints,
            )
        }

        else -> {
            null
        }
    }
