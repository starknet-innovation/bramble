package org.bramble.wallet

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.espresso.Espresso.pressBack
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.bramble.core.ContactCardParse
import org.bramble.core.NetworkId
import org.bramble.core.walletContactCardParse
import org.bramble.wallet.ui.shortAddress
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestName
import org.junit.runner.RunWith

/**
 * Shared accounts on the offline [FixtureNode], port of the create and saved-setup stories of the
 * iOS `NostrMultisigFlowTests`: create a 2-of-2 with the co-signer's wallet card (from
 * `ui-coordination.json`, which the Rust suite writes and verifies), see this wallet's account
 * offered under its family and as the deployment signer, see Fund show the predicted address, the
 * quoted minimum and a zero balance (so Deploy is not reached), then open the saved setup from the
 * list, resume it, and stop watching it. The relay sync and add-by-address stories need a scripted relay and
 * authority answers this node does not model, so they stay iOS-only for now.
 */
@RunWith(AndroidJUnit4::class)
class NostrMultisigFlowTest {
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()

    @get:Rule val name = TestName()

    private fun fixture(): JSONObject {
        val assets = InstrumentationRegistry.getInstrumentation().context.assets
        return JSONObject(assets.open("ui-coordination.json").bufferedReader().use { it.readText() })
    }

    @Test
    fun createFundResumeSharedAccount() {
        val fixture = fixture()
        val predicted = shortAddress(fixture.getString("predictedAddress"))
        val node = FixtureNode(deployed = true)
        val r = Robot(rule, name.methodName)
        r.waitForButton("Create a new wallet")
        openPublicWalletOn(node)
        r.waitForHome()

        r.tapDescribed("Settings")
        r.tap("Shared accounts")
        r.waitForText("No shared accounts are saved on this network yet.")
        r.tap("Create a multisig")
        r.waitForText("1 signer")
        r.waitFor(hasText("Bramble account · Key ", substring = true))
        r.tap("Add participant")
        r.tap("Wallet card")
        r.typeSecret("Participant name", "Bob")
        r.typeSecret("Shared wallet card", fixture.getString("cosignerCardMainnet"))
        r.tap("Add full contact")
        r.waitForText("2 signers")
        r.snapshot("participants")
        r.tap("Continue to approval")
        r.typeSecret("Signatures required", "2")
        r.waitForText("Deployment signer")
        r.waitFor(hasText("Check fee and address") and hasClickAction() and isEnabled(), TIMEOUT_MS)
        r.tap("Check fee and address")

        r.waitForText("Fund this multisig", TIMEOUT_MS)
        r.waitForText(predicted)
        r.snapshot("fund")
        r.tap("Check funding")
        r.waitForText("Balance: 0 STRK", TIMEOUT_MS)
        rule.onAllNodes(hasText("Deploy multisig")).assertCountEquals(0)
        r.tapDescribed("Back")

        // The saved setup is listed with its threshold, opens to its home, and resumes.
        r.waitFor(hasText(predicted) and hasText("2 of 2 signers"), TIMEOUT_MS)
        r.tap(predicted)
        r.tap("Deploy")
        // Resuming opens the saved setup at Approval, its signers restored.
        r.waitForText("Complete multisig setup", TIMEOUT_MS)
        r.waitForText("Check fee and address")
        r.tapDescribed("Back")
        r.tap("Transactions")
        r.waitForText("Co-signer updates")
        r.snapshot("shared-home")
        r.tap("Stop watching")
        r.waitForText("Stop watching this shared account?")
        r.tap("Stop watching")
        // Never deployed: this record holds the only copy of its setup, so the core asks again.
        r.waitForText(
            "This multisig isn't deployed. Removing it deletes the setup needed to deploy it. " +
                "Press again to remove it.",
        )
        r.tap("Stop watching")
        r.waitForText("No shared accounts are saved on this network yet.", TIMEOUT_MS)
        assertEquals("nothing is ever broadcast", 0, node.writes.get())
    }

    /**
     * Issue #1251 step 8: the multisig stack lives in a ViewModel in the wallet entry's store, so a
     * configuration change keeps the inner screen, and back still pops it before the wallet's.
     */
    @Test
    fun innerScreenSurvivesRecreation() {
        val r = Robot(rule, name.methodName)
        r.waitForButton("Create a new wallet")
        openPublicWalletOn(FixtureNode(deployed = true))
        r.waitForHome()
        r.tapDescribed("Settings")
        r.tap("Shared accounts")
        r.tap("Add shared account")
        r.waitForText("Sync or resume a Ready multisig")
        rule.activityRule.scenario.recreate()
        r.waitForText("Sync or resume a Ready multisig")
        pressBack()
        r.waitForText("No shared accounts are saved on this network yet.")
        pressBack()
        r.waitForText("Shared accounts")
        assertFalse("back left the multisig stack", r.hasTextNow("No shared accounts are saved on this network yet."))
    }

    /** A card whose keys differ from the saved contact's is refused, and its key does not stay a signer. */
    @Test
    fun aCardWithOtherKeysIsNotAdded() {
        val card = fixture().getString("cosignerCardMainnet")
        val r = Robot(rule, name.methodName)
        r.waitForButton("Create a new wallet")
        openPublicWalletOn(FixtureNode(deployed = true))
        r.waitForHome()
        onMainThread {
            val bob = (walletContactCardParse(card, NetworkId.MAINNET) as ContactCardParse.Valid).card
            coordination.saveContact("Bob", bob.address, "0x1234", null)
        }

        r.tapDescribed("Settings")
        r.tap("Shared accounts")
        r.tap("Create a multisig")
        r.waitForText("1 signer")
        r.tap("Add participant")
        r.tap("Wallet card")
        r.typeSecret("Participant name", "Bob")
        r.typeSecret("Shared wallet card", card)
        r.tap("Add full contact")
        r.waitForText("This contact is saved with different keys. Remove it first if you mean to replace them.")
        r.tapDescribed("Back to signer setup")
        r.waitForText("1 signer")
    }

    private companion object {
        const val TIMEOUT_MS = 20_000L
    }
}
