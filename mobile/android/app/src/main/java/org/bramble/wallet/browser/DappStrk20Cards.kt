package org.bramble.wallet.browser

import org.bramble.core.DappCard
import org.bramble.core.NetworkId
import org.bramble.core.PrivacyCapabilities
import org.bramble.core.Strk20ShadowScope
import org.bramble.core.WalletCore

/**
 * What a STRK20 site card says (wallet-core v0.19.0), in the extension's words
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

/** The extension's close-only STRK20 notices (`strk20-notice.ts`) mobile can tell before approval. */
internal enum class Strk20Notice(
    val line: String,
) {
    SERVICES_UNAVAILABLE(DappCopy.strk20ServicesUnavailableNotice),
    RECORD_LIMIT(DappCopy.strk20RecordLimitNotice),
}

/**
 * `MAX_SHADOW_SCOPES` in wallet-core's `vault_rules.rs` (the extension's
 * `MAX_SHADOW_ACCOUNT_SCOPES`): the vault's shadow scope table holds at most this many records.
 */
internal const val SHADOW_SCOPE_LIMIT = 128

/** The core's text for a `shadow_account_invoke` action line (`private_invoke_transport.rs`). */
private const val SHADOW_ACTION_PREFIX = "Shadow account "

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

/**
 * The close-only notice [kind] gets instead of its card, or null. Only mainnet has a shadow account
 * anonymizer (wallet-core `shadow.rs`, `active_anonymizer`), so a shadow request elsewhere is
 * "not set up"; a scope the card's account has not recorded for (origin, label) when the table is
 * full is the record limit. [scopes] lists every account's recorded scopes for its current pool,
 * by account id; null when they cannot be read.
 */
internal fun strk20Notice(
    kind: DappCard,
    origin: String,
    scopes: () -> Map<String, List<Strk20ShadowScope>>?,
): Strk20Notice? =
    when (kind) {
        is DappCard.Strk20ShadowCommitment -> {
            if (kind.network != NetworkId.MAINNET) {
                Strk20Notice.SERVICES_UNAVAILABLE
            } else {
                // ponytail: counts the current pool's records only; an older pool's records make
                // the core refuse after approval instead (a failed request, never a broken vault).
                val recorded = scopes() ?: return null
                val known = recorded[kind.accountId].orEmpty().any { it.origin == origin && it.label == kind.label }
                Strk20Notice.RECORD_LIMIT.takeIf { !known && recorded.values.sumOf { it.size } >= SHADOW_SCOPE_LIMIT }
            }
        }

        is DappCard.Strk20Invoke -> {
            Strk20Notice.SERVICES_UNAVAILABLE.takeIf {
                kind.network != NetworkId.MAINNET && kind.actions.any { it.startsWith(SHADOW_ACTION_PREFIX) }
            }
        }

        else -> {
            null
        }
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
            val control =
                listOf(
                    DappCopy.strk20ShadowControl,
                ).filter { kind.actions.any { it.startsWith(SHADOW_ACTION_PREFIX) } }
            Strk20CardCopy(
                DappCopy.strk20InvokeTitle,
                DappCopy.strk20Approve,
                kind.address,
                kind.actions.ifEmpty { listOf(DappCopy.strk20Outcome) } + control,
                null,
                DappCopy.strk20Constraints,
            )
        }

        else -> {
            null
        }
    }

/**
 * Every account's recorded shadow scopes for its current pool, by account id, for [strk20Notice];
 * null when the accounts cannot be read. An account with no private route has no records; the
 * core refuses whatever this misses.
 */
internal fun shadowScopes(core: WalletCore): Map<String, List<Strk20ShadowScope>>? =
    runCatching { core.allAccountRecords() }.getOrNull()?.associate { account ->
        account.id to runCatching { core.strk20ShadowScopes(account.id) }.getOrDefault(emptyList())
    }
