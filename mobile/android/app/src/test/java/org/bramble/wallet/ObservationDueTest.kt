package org.bramble.wallet

import org.bramble.core.ActivityEntry
import org.bramble.core.ActivityKind
import org.bramble.core.NetworkId
import org.bramble.core.TxStatus
import org.junit.Assert.assertEquals
import org.junit.Test

/** The slow pass's receipt-fee backfill (audit A13) in the observation pass's selection. */
class ObservationDueTest {
    private fun row(
        hash: String,
        status: TxStatus,
    ) = ActivityEntry(
        accountId = "SN_SEPOLIA:0x1",
        amount = null,
        counterparty = null,
        failureNotice = null,
        finalizedOnL1 = null,
        hash = hash,
        kind = ActivityKind.INVOKE,
        network = NetworkId.SEPOLIA,
        notFoundCount = null,
        status = status,
        submittedAt = 0uL,
        summary = "Send 1 STRK",
        token = null,
    )

    @Test
    fun backfillRowIsReadOnSlowPass() {
        val slow = 900_000uL
        val settled = row("0xb001", TxStatus.REVERTED)
        val other = row("0xb002", TxStatus.REVERTED)
        val pending = row("0xb003", TxStatus.PENDING)

        fun due(
            observedAtMs: Map<String, ULong>,
            now: ULong,
        ) = dueForObservation(
            listOf(settled, other, pending),
            backfill = setOf(settled.hash, pending.hash),
            observedAtMs = observedAtMs,
            now = now,
            observed = { record, _ -> record.status == TxStatus.PENDING },
            periodFor = { slow },
        ).map { it.hash }

        // Read once each, the pending row not twice; a settled row the core does not name is not read.
        assertEquals(listOf(settled.hash, pending.hash), due(emptyMap(), slow))
        // Within its period it waits; a slow period later (a failed read included) it is read again.
        assertEquals(emptyList<String>(), due(mapOf(settled.hash to 1uL, pending.hash to 1uL), slow))
        assertEquals(listOf(settled.hash), due(mapOf(settled.hash to 0uL, pending.hash to 1uL), slow))
    }
}
