package org.bramble.wallet

import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.Espresso.pressBack
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.withContentDescription
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.bramble.wallet.design.secretFieldTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestName
import org.junit.runner.RunWith

/**
 * Issue #1251 step 8: a configuration change mid-onboarding keeps the step (its stack lives in
 * `OnboardingViewModel`) but drops every typed secret, which stays in the composition. A step whose
 * secret input is gone shows empty fields, or, for the passphrase step of an import, goes back to
 * the recovery phrase step rather than import no phrase. A lock still restarts at welcome (T3).
 */
@RunWith(AndroidJUnit4::class)
class OnboardingRecreationTest {
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()

    @get:Rule val name = TestName()

    private fun robot() = Robot(rule, name.methodName).apply { waitForButton("Create a new wallet") }

    private fun recreate() {
        rule.activityRule.scenario.recreate()
        rule.waitForIdle()
    }

    private fun assertEmpty(label: String) = onView(withContentDescription(label)).check(matches(withText("")))

    private fun absent(label: String) =
        rule
            .onAllNodes(hasTestTag(secretFieldTag(label)))
            .fetchSemanticsNodes()
            .isEmpty()

    @Test
    fun passphraseKeepsStepNotText() {
        val r = robot()
        r.tap("Create a new wallet")
        r.typeSecret("Vault passphrase", PublicWallet.PASSPHRASE)
        r.typeSecret("Confirm passphrase", PublicWallet.PASSPHRASE)
        recreate()
        r.waitFor(hasTestTag(secretFieldTag("Vault passphrase")))
        assertEmpty("Vault passphrase")
        assertEmpty("Confirm passphrase")
        // The stack survived too: back returns to welcome.
        pressBack()
        r.waitForButton("Create a new wallet")
    }

    @Test
    fun importFallsBackToPhrase() {
        val r = robot()
        r.tap("Add an existing wallet")
        r.tap("Recovery phrase")
        PublicWallet.PHRASE.split(" ").forEachIndexed { index, word -> r.typeSecret("Word ${index + 1}", word) }
        r.tap("Continue")
        r.waitFor(hasTestTag(secretFieldTag("Vault passphrase")))
        recreate()
        // The typed phrase is gone, so the step that would import it is too.
        r.waitFor(hasTestTag(secretFieldTag("Word 1")))
        assertEmpty("Word 1")
        assertTrue("the passphrase step is gone", absent("Vault passphrase"))
        assertEquals(Route.ONBOARDING, r.onMain { route.value })
        pressBack()
        r.waitForText("Choose how to add your wallet")
    }

    @Test
    fun lockRestartsAtWelcome() {
        val r = robot()
        r.tap("Add an existing wallet")
        r.tap("Recovery phrase")
        r.typeSecret("Word 1", PublicWallet.PHRASE.split(" ").first())
        recreate()
        r.waitFor(hasTestTag(secretFieldTag("Word 1")))
        val before = r.onMain { onboardingGeneration.value }
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.waitUntil(5_000) { r.onMain { onboardingGeneration.value } == before + 1 }
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        r.waitForButton("Create a new wallet")
        assertTrue("the recovery grid is gone", absent("Word 1"))
        // Back again: the grid opens empty.
        r.tap("Add an existing wallet")
        r.tap("Recovery phrase")
        r.waitFor(hasTestTag(secretFieldTag("Word 1")))
        assertEmpty("Word 1")
    }
}
