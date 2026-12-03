package org.bramble.wallet.privacy

import org.bramble.core.Strk20Phase
import org.bramble.core.Strk20Progress
import org.junit.Assert.assertEquals
import org.junit.Test

/** The activation wait's liveness line, as the extension's `preparationProgressText` builds it. */
class ActivationCopyTest {
    @Test
    fun progressReadsLikeTheExtension() {
        assertEquals(
            "Proving (attempt 2 of 3) · 1 min 12 s",
            progressText(Strk20Progress(Strk20Phase.PROVING, 2u, 3u), 72),
        )
        assertEquals(
            "Building the proof request · 5 s",
            progressText(Strk20Progress(Strk20Phase.BUILDING_PROOF_REQUEST, 1u, 1u), 5),
        )
        assertEquals("Hint", livenessText(null, 5, "Hint"))
    }
}
