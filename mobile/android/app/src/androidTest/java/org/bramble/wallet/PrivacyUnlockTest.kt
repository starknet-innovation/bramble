package org.bramble.wallet

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.send.SendCopy
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestName
import org.junit.runner.RunWith

/**
 * Settings' "Unlock private transactions" (the extension's `privacy-unlock.ts`) shows only when
 * the build offers a private write, and on an account with no paused write says so.
 */
@RunWith(AndroidJUnit4::class)
class PrivacyUnlockTest {
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()

    @get:Rule val name = TestName()

    @After
    fun restoreWrites() {
        PrivacyWrites.forced = false
    }

    @Test
    fun rowHiddenWithoutWrites() {
        val r = openSettings(writes = false)
        assertFalse("no row while writes are off", r.hasTextNow(PrivacyCopy.unlockTitle))
    }

    @Test
    fun nothingToUnlock() {
        val r = openSettings(writes = true)
        r.tap(PrivacyCopy.unlockTitle)
        r.waitForText(PrivacyCopy.unlockRiskTitle)
        r.tap(PrivacyCopy.unlockConfirm)
        r.waitForText(PrivacyCopy.unlockNone)
        r.snapshot("privacy-unlock-none")
    }

    private fun openSettings(writes: Boolean): Robot {
        val r = Robot(rule, name.methodName)
        r.waitForButton("Create a new wallet")
        openPublicWalletOn(FixtureNode(deployed = true))
        r.waitForHome()
        PrivacyWrites.forced = writes
        r.tapDescribed("Settings")
        r.waitForText(SendCopy.settingsThisAccount.uppercase())
        return r
    }
}
