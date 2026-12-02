package org.bramble.wallet.send

import org.junit.Assert.assertEquals
import org.junit.Test

/** `bindTransferExits`: the receipt reads "Back", or names the deployment a funding send serves. */
class SendExitTest {
    @Test
    fun fundingSendFinishesAtDeploy() {
        assertEquals("Back", finishLabel(completesDeployment = false))
        assertEquals("Deploy Multisignature Account", finishLabel(completesDeployment = true))
    }
}
