package org.bramble.wallet

import android.os.Bundle
import android.os.Parcel
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.Espresso.pressBack
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.withContentDescription
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.bramble.wallet.privacy.PrivacyCopy
import org.bramble.wallet.privacy.PrivacyJourneyViewModel
import org.bramble.wallet.privacy.PrivacyWrites
import org.bramble.wallet.send.SendCopy
import org.bramble.wallet.swap.SwapCopy
import org.bramble.wallet.ui.shortAddress
import org.bramble.wallet.ui.wallet.WalletKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestName
import org.junit.runner.RunWith

/**
 * Issue #1251: a configuration change (rotation, fold, resize, theme, locale) recreates
 * [MainActivity]. The user's place and typed input must survive it in memory, a Confirm already
 * running must still reach its outcome, a lock must still clear the restored stack (T3), and
 * nothing typed may reach the saved-instance Bundle (T10). All on the offline [FixtureNode].
 *
 * Staking has no case here: [StakingTest] has no Confirm path on fixtures (the validator list
 * fails offline), so there is nothing to hold in flight.
 */
@RunWith(AndroidJUnit4::class)
class RecreationTest {
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()

    @get:Rule val name = TestName()

    private fun open(
        node: FixtureNode,
        portfolioTransport: org.bramble.wallet.portfolio.PortfolioTransport = node.portfolioTransport(),
    ): Robot {
        val r = Robot(rule, name.methodName)
        r.waitForButton("Create a new wallet")
        openPublicWalletOn(node, portfolioTransport)
        r.waitForHome()
        return r
    }

    /** Send, a recipient, Continue, then [AMOUNT] typed on the details face. */
    private fun Robot.typeSend() {
        tap("Send")
        waitForText(SendCopy.sendTo)
        typeSecret(SendCopy.recipientFieldLabel, RECIPIENT)
        tap(SendCopy.continueWithAddress)
        waitFor(hasText(SendCopy.reviewLabel) and hasClickAction())
        typeSecret(SendCopy.amountLabel, AMOUNT)
    }

    private fun Robot.assertSendDetails() {
        waitFor(hasText(SendCopy.reviewLabel) and hasClickAction())
        waitForText(shortAddress(RECIPIENT))
        onView(withContentDescription(SendCopy.amountLabel)).check(matches(withText(AMOUNT)))
    }

    private fun recreate() {
        rule.activityRule.scenario.recreate()
        rule.waitForIdle()
    }

    @Test
    fun sendInputSurvivesRecreation() {
        val r = open(FixtureNode(deployed = true, funded = true))
        r.typeSend()
        r.assertSendDetails()
        recreate()
        r.assertSendDetails()
    }

    /**
     * The fixture refuses the write, so the outcome is the failure face; either outcome offers
     * "View activity". The fixture answers at once, so the recreation lands right after the tap
     * rather than strictly mid-flight.
     */
    @Test
    fun swapConfirmSurvivesRecreation() {
        val node = FixtureNode(deployed = true, funded = true)
        val rpc = node.portfolioTransport()
        val r =
            open(node) { request ->
                if ("api.avnu.fi" in request.url) SwapFlowTest.CannedAvnu.perform(request) else rpc.perform(request)
            }
        r.tap(SwapCopy.homeAction)
        r.typeSecret(SwapCopy.amountToSell, "0.01")
        r.waitForText("12.5", timeoutMs = TIMEOUT_MS)
        r.tap(SwapCopy.review)
        r.tap(SwapCopy.confirm, timeoutMs = TIMEOUT_MS)
        recreate()
        r.waitForButton(SwapCopy.viewActivity, timeoutMs = TIMEOUT_MS)
    }

    /**
     * Navigation 3 refuses two entries with one key, so pushing a key already on the stack closes
     * the screens above it instead (single-top), and the journey under it keeps its input.
     */
    @Test
    fun pushIsSingleTop() {
        val r = open(FixtureNode(deployed = true, funded = true))
        r.typeSend()
        val app = r.app
        rule.runOnUiThread { app.push(WalletKey.Tokens) }
        rule.runOnUiThread { app.push(WalletKey.Send(null)) }
        r.assertSendDetails()
        assertEquals(listOf(WalletKey.Dock, WalletKey.Send(null)), rule.runOnUiThread { app.stack.toList() })
    }

    /** The stack is held in AppViewModel, so the open flow outlives the activity. */
    @Test
    fun stackSurvivesRecreation() {
        val r = open(FixtureNode(deployed = true, funded = true))
        r.tap("Send")
        r.waitForText(SendCopy.sendTo)
        recreate()
        r.waitForText(SendCopy.sendTo)
        pressBack()
        r.waitForHome()
    }

    @Test
    fun lockClearsRestoredStack() {
        val r = open(FixtureNode(deployed = true, funded = true))
        r.tap("Send")
        r.waitForText(SendCopy.sendTo)
        recreate()
        // The restored stack must be the one a lock then clears.
        r.waitForText(SendCopy.sendTo)
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.waitUntil(5_000) { r.onMain { route.value } == Route.LOCKED }
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        r.waitForText("Welcome back")
        r.typeSecret("Enter your passphrase", PublicWallet.PASSPHRASE)
        r.tap("Unlock")
        r.waitForHome()
        assertFalse("a lock clears the stack", r.hasTextNow(SendCopy.sendTo))
    }

    /**
     * T3: a lock clears every entry's ViewModels, even when the activity is recreated after the
     * lock but before the wallet shell could leave the composition (the backgrounded activity
     * stops recomposing). A probe stands in for a flow's ViewModel in Send's entry store.
     */
    @Test
    fun lockClearsEntryViewModels() {
        val r = open(FixtureNode(deployed = true, funded = true))
        r.tap("Send")
        r.waitForText(SendCopy.sendTo)
        val send = WalletKey.Send(null)
        var probe: Probe? = null
        rule.activityRule.scenario.onActivity { activity ->
            val app = ViewModelProvider(activity)[AppViewModel::class.java]
            val store = app.entryStores.getOrCreate("$send:${send::class}")
            probe = ViewModelProvider.create(store, viewModelFactory { initializer { Probe() } })[Probe::class]
        }
        rule.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        rule.waitUntil(5_000) { r.onMain { route.value } == Route.LOCKED }
        recreate()
        rule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        r.waitForText("Welcome back")
        assertTrue("a lock clears the entry's ViewModels", probe!!.cleared)
    }

    /**
     * Token detail's Unshield hands its spend to the privacy journey's entry
     * ([PrivacyJourneyViewModel]): a recreation keeps the same spend and its typed amount, and a
     * lock closes and drops it in the same call, before the entry leaves the composition (T3).
     */
    @Test
    fun unshieldSurvivesThenLockCloses() {
        val r = open(FixtureNode(deployed = true, funded = true))
        PrivacyWrites.apply(checkNotNull(PrivacyWrites.core), force = true)
        val strk = r.onMain { networkInfo.tokens.first { it.symbol == "STRK" }.address }
        val key = WalletKey.Privacy(strk, unshield = true)
        val app = r.app
        rule.runOnUiThread { app.push(key) }
        r.typeSecret(PrivacyCopy.unshieldAmount, AMOUNT)
        val opened = checkNotNull(journey(key).spend) { "Unshield opened no spend" }
        recreate()
        onView(withContentDescription(PrivacyCopy.unshieldAmount)).check(matches(withText(AMOUNT)))
        val held = journey(key)
        assertSame("a recreation keeps the spend", opened, held.spend)
        val dropped =
            r.onMain {
                lock()
                held.spend == null
            }
        assertTrue("a lock drops the spend at once", dropped)
    }

    /** The privacy journey's ViewModel in [key]'s entry; fails rather than make a new one. */
    private fun journey(key: WalletKey.Privacy): PrivacyJourneyViewModel {
        var held: PrivacyJourneyViewModel? = null
        rule.activityRule.scenario.onActivity { activity ->
            val app = ViewModelProvider(activity)[AppViewModel::class.java]
            val store = app.entryStores.getOrCreate("$key:${key::class}")
            val factory = viewModelFactory { initializer<PrivacyJourneyViewModel> { error("not the entry's") } }
            held = ViewModelProvider.create(store, factory)[PrivacyJourneyViewModel::class]
        }
        return checkNotNull(held)
    }

    /** Stands in for a per-flow ViewModel; records [onCleared]. */
    class Probe : ViewModel() {
        var cleared = false

        override fun onCleared() {
            cleared = true
        }
    }

    /** Threat T10: what the activity saves holds neither the typed recipient nor the amount. */
    @Test
    fun savedStateHoldsNoTypedInput() {
        val r = open(FixtureNode(deployed = true, funded = true))
        r.typeSend()
        var saved = ""
        rule.activityRule.scenario.onActivity { activity ->
            val bundle = Bundle()
            InstrumentationRegistry.getInstrumentation().callActivityOnSaveInstanceState(activity, bundle)
            saved = stringify(bundle)
        }
        assertFalse("recipient in saved state", saved.contains(RECIPIENT.removePrefix("0x"), ignoreCase = true))
        assertFalse("amount in saved state", saved.contains(AMOUNT))
    }

    private companion object {
        const val TIMEOUT_MS = 20_000L
        const val RECIPIENT = "0x3fa78c2861131190760b151f3ee110f473940eca3fec8cc423ecc307b5241a3"

        /** Distinctive enough that no unrelated saved value contains it by chance. */
        const val AMOUNT = "1.2345678"

        /**
         * Everything [bundle] holds, nested values included, as the bytes it would be written to
         * the system with, read both as UTF-16 (Parcel strings) and UTF-8 (string8 and blobs).
         */
        fun stringify(bundle: Bundle): String {
            val parcel = Parcel.obtain()
            try {
                bundle.writeToParcel(parcel, 0)
                val bytes = parcel.marshall()
                return String(bytes, Charsets.UTF_16LE) + String(bytes, Charsets.UTF_8)
            } finally {
                parcel.recycle()
            }
        }
    }
}
