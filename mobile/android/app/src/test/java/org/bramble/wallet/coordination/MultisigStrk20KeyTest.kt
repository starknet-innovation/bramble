package org.bramble.wallet.coordination

import org.bramble.core.MultisigStrk20KeyStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A shared account's private-balance section, twin of the iOS `MultisigStrk20KeyTests` rules:
 * which controls show for each key status, the status line, and when the section shows at all.
 * The core calls themselves are covered on iOS and in wallet-core, which load the native core.
 */
class MultisigStrk20KeyTest {
    @Test
    fun controlsFollowTheExtension() {
        assertEquals(
            listOf(Strk20KeyControl.CREATE),
            strk20KeyControls(MultisigStrk20KeyStatus.ABSENT, canWrite = true),
        )
        assertEquals(emptyList<Strk20KeyControl>(), strk20KeyControls(MultisigStrk20KeyStatus.ABSENT, canWrite = false))
        assertEquals(
            listOf(Strk20KeyControl.SHARE, Strk20KeyControl.DROP),
            strk20KeyControls(MultisigStrk20KeyStatus.HELD, canWrite = true),
        )
        assertEquals(listOf(Strk20KeyControl.DROP), strk20KeyControls(MultisigStrk20KeyStatus.HELD, canWrite = false))
        assertEquals(
            listOf(Strk20KeyControl.DROP),
            strk20KeyControls(MultisigStrk20KeyStatus.CONFLICT, canWrite = true),
        )
    }

    @Test
    fun linesAreTheExtensionsCopy() {
        assertNull(strk20KeyLine(MultisigStrk20KeyStatus.ABSENT, dropArmed = false))
        assertEquals(
            "This wallet holds the viewing key.",
            strk20KeyLine(MultisigStrk20KeyStatus.HELD, dropArmed = false),
        )
        assertEquals(
            "A co-owner sent a different viewing key. This wallet kept its own.",
            strk20KeyLine(MultisigStrk20KeyStatus.CONFLICT, dropArmed = false),
        )
        assertEquals(
            "This wallet forgets the viewing key. Co-owners who have it still can. Press again to drop it.",
            strk20KeyLine(MultisigStrk20KeyStatus.HELD, dropArmed = true),
        )
        assertEquals(
            "Anyone with the viewing key can see all of this multisig's private activity.",
            MultisigSetupCopy.strk20KeyNote,
        )
    }

    @Test
    fun sectionShowsWhenItCanAct() {
        val held = Strk20KeyPhase.Ready(MultisigStrk20KeyStatus.HELD)
        val absent = Strk20KeyPhase.Ready(MultisigStrk20KeyStatus.ABSENT)
        val conflict = Strk20KeyPhase.Ready(MultisigStrk20KeyStatus.CONFLICT)
        assertFalse(strk20SectionShows(held, configured = false, canWrite = true))
        assertTrue(strk20SectionShows(Strk20KeyPhase.Loading, configured = true, canWrite = true))
        assertFalse(strk20SectionShows(Strk20KeyPhase.Loading, configured = true, canWrite = false))
        assertFalse(strk20SectionShows(Strk20KeyPhase.Failed, configured = true, canWrite = false))
        assertFalse(strk20SectionShows(absent, configured = true, canWrite = false))
        assertTrue(strk20SectionShows(conflict, configured = true, canWrite = false))
        assertTrue(strk20SectionShows(held, configured = true, canWrite = false))
    }
}
