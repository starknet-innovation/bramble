package org.bramble.wallet.coordination

// Renaming a shared account (audit A7) and its silent refresh on open (A8, A20): extensions so the
// store keeps to its state, as `classDeclared`.

/**
 * `wallet.renameMultisig`: [name] is trimmed and a blank one sent as none (which clears it), as
 * the extension's form does; the core refuses an over-long name or an unknown id. Returns the
 * toast copy.
 */
suspend fun CoordinationStore.renameShared(
    id: String,
    name: String,
): String {
    val next = multisigNameInput(name)
    work { core.renameMultisig(id, next) }
    refresh()
    return if (next == null) "Name cleared" else "Name saved"
}

/**
 * The extension's silent `refreshMultisig` when a shared account opens: a fresh authority read,
 * the read that settles its stale signed intents, then the core's reconcile. Every failure is
 * swallowed, and the core changes nothing unless a node answered, so an unreachable chain never
 * downgrades the stored view. One refresh per account at a time.
 */
suspend fun CoordinationStore.refreshShared(id: String) {
    val record = multisigs.value.firstOrNull { it.id == id } ?: return
    if (!refreshing.add(id)) return
    val started = generation
    try {
        val info = network()
        val now = System.currentTimeMillis().toULong()
        val refreshed =
            runCatching {
                val authority = readAuthority(record.address, info, chainPost)
                // Best effort: without it the stale intents wait for the next action, as in the core.
                val stale = runCatching { work { core.multisigRefreshRead(id, now) } }.getOrNull()
                stale?.let { read -> readState(info, chainPost) { read } }
                work { core.refreshMultisig(authority, null, stale) }
            }
        if (refreshed.isSuccess && started == generation) refresh()
    } finally {
        refreshing.remove(id)
    }
}
