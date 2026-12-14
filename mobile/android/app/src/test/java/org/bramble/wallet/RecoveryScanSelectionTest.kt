package org.bramble.wallet

import org.bramble.core.AccountFamily
import org.bramble.core.CoreException
import org.bramble.core.Ladder
import org.bramble.core.RecoveryCandidate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * [selectionFor] is the one place a pick becomes restore input: only a row the core found by its
 * pasted address carries that address, and OpenZeppelin never carries a class. [finderLine] gives
 * the extension's finder lines for the core's refusals.
 */
class RecoveryScanSelectionTest {
    private fun row(
        family: AccountFamily,
        byAddress: Boolean,
    ) = RecoveryCandidate(
        key = "row",
        family = family,
        ladder = Ladder.ARGENT_X,
        classHash = "0x36078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f",
        accountIndex = 2u,
        address = "0x7e57ad0e55a11ce00000000000000000000000000000000000000000000001",
        shortAddress = "0x7e57…0001",
        title = "Account 2",
        hint = "Deployed on Starknet",
        deployed = true,
        funded = false,
        selectable = true,
        autoSelect = true,
        byAddress = byAddress,
    )

    @Test
    fun onlyFoundRowsCarryAddress() {
        val scanned = selectionFor(row(AccountFamily.ARGENT, byAddress = false))
        assertNull(scanned.address)
        assertEquals(Ladder.ARGENT_X, scanned.ladder)
        assertEquals(2u, scanned.accountIndex)

        val found = selectionFor(row(AccountFamily.ARGENT, byAddress = true))
        assertEquals("0x7e57ad0e55a11ce00000000000000000000000000000000000000000000001", found.address)
        assertEquals("0x36078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f", found.classHash)

        assertNull(selectionFor(row(AccountFamily.OPEN_ZEPPELIN, byAddress = false)).classHash)
    }

    @Test
    fun refusalsReadAsFinderLines() {
        fun line(reason: String) = finderLine(CoreException.InvalidInput(reason), "Mainnet")
        assertEquals("That doesn't look like a Starknet address.", line("invalid account address to import"))
        assertEquals(
            "No account found at this address on Mainnet. Check the address and network.",
            line("no account at this address on this network"),
        )
        assertEquals("Couldn't confirm this account. Try again.", line("account lookup sources disagree"))
        assertEquals("Couldn't check this account. Try again.", line("account lookup unavailable"))
        assertEquals(
            "This recovery phrase doesn't control that account.",
            line("recovery phrase does not control this account"),
        )
        assertEquals(FINDER_FALLBACK, finderLine(CoreException.Locked(), "Mainnet"))
    }
}
