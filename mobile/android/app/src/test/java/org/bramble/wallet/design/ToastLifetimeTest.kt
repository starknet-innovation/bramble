package org.bramble.wallet.design

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The toast's tone lifetimes, as iOS `ToastHost`: an error stays longer than a confirmation. */
class ToastLifetimeTest {
    @Test
    fun errorsOutlastConfirmations() {
        assertEquals(BrambleToast.errorMs, toastLifetimeMs(positive = false))
        assertEquals(BrambleToast.successMs, toastLifetimeMs(positive = true))
        assertTrue(toastLifetimeMs(positive = false) > toastLifetimeMs(positive = true))
    }
}
