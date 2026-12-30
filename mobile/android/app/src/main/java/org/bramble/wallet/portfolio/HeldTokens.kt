package org.bramble.wallet.portfolio

import org.bramble.core.TokenBalance
import org.bramble.core.TokenConfig

// Held curated tokens (`readAccountPortfolio`'s `curatedProbe` and `trackHeldCuratedTokens`), port of
// iOS `PortfolioStore+Tokens.swift` `trackHeldTokens`: the core decides when a probe is due and which
// held tokens to track; this file only sequences the read.

/**
 * `curatedProbe` + `trackHeldCuratedTokens` after a live balance read (iOS `trackHeldTokens`): when a
 * probe is due for this unlock session ([gen]) and account ([force] is the person's refresh), reads
 * the curated tokens and tracks those held, except any the person removed. Returns the balances of
 * the tokens it tracked; null when it tracked none or the scope has changed since [gen].
 */
internal suspend fun PortfolioStore.trackHeldTokens(
    gen: Int,
    force: Boolean,
): List<TokenBalance>? {
    val current = scope.value ?: return null
    val key = "$gen:${current.accountId}"
    val now = clock().toLong().toULong()
    val held =
        heldProbe(
            due = preferences.curatedProbeDue(key, now, force),
            read = { discoverTokens().getOrNull()?.takeIf { gen == readGeneration } },
            ran = { preferences.curatedProbeRan(key, now) },
            track = { preferences.trackHeld(current.network.network, it) },
        )
    return held.takeIf { it.isNotEmpty() && gen == readGeneration }?.also { preferencesRevision.value += 1 }
}

/**
 * Runs a due probe: [read] the held curated tokens (null when the read failed, which records no
 * probe), mark it [ran], and return the balances of only those [track] tracked, so a token the
 * person removed never shows.
 */
internal suspend fun heldProbe(
    due: Boolean,
    read: suspend () -> List<TokenBalance>?,
    ran: () -> Unit,
    track: (List<String>) -> List<TokenConfig>,
): List<TokenBalance> {
    val found = if (due) read() else null
    if (found == null) return emptyList()
    ran()
    val added = track(found.map { it.token.address }).map { it.id }.toSet()
    return found.filter { it.token.id in added }
}
