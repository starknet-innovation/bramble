package org.bramble.wallet

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNode
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.bramble.wallet.coordination.DeleteIntentButton
import org.bramble.wallet.coordination.MultisigCopy
import org.bramble.wallet.coordination.SignaturePasteSection
import org.bramble.wallet.design.BrambleTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The intent card's paste and delete controls (#990), twin of the iOS
 * `MultisigTransactionsFlowTests.testPasteRefusedAndDeleteAfterConfirm`: the pasted fragment goes to
 * the card as typed once "Verify and add signature" is pressed, never while empty, and "Delete saved
 * transaction" asks again ("Confirm delete") before it deletes. The card's own wiring to the core is
 * `MultisigTransactionsTest`'s.
 */
@RunWith(AndroidJUnit4::class)
class MultisigIntentSectionsTest {
    @get:Rule val rule = createComposeRule()

    private fun tap(text: String) = rule.onAllNodes(hasText(text) and hasClickAction())[0].performClick()

    @Test
    fun pastedFragmentIsHandedOver() {
        val added = mutableListOf<String>()
        rule.setContent { BrambleTheme { SignaturePasteSection(busy = false) { added += it } } }
        tap(MultisigCopy.collabAddTitle)
        rule.onAllNodes(hasText(MultisigCopy.collabVerifyAdd) and hasClickAction())[0].assertIsNotEnabled()
        // The tag sits on the field's wrapper column, so type into the editable node under it.
        val field = hasSetTextAction() and hasAnyAncestor(hasTestTag("multisig-signature-fragment"))
        rule.onNode(field).performTextInput("{}")
        rule.onAllNodes(hasText(MultisigCopy.collabVerifyAdd) and hasClickAction())[0].assertIsEnabled()
        tap(MultisigCopy.collabVerifyAdd)
        assertEquals(listOf("{}"), added)
    }

    @Test
    fun deleteAsksAgainFirst() {
        var deletes = 0
        rule.setContent {
            BrambleTheme {
                var confirming by remember { mutableStateOf(false) }
                DeleteIntentButton(confirming, busy = false) { if (confirming) deletes++ else confirming = true }
            }
        }
        tap(MultisigCopy.intentsDelete)
        assertEquals(0, deletes)
        tap(MultisigCopy.intentsConfirmDelete)
        assertEquals(1, deletes)
    }
}
