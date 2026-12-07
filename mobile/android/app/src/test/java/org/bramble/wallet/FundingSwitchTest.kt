package org.bramble.wallet

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * "Fund from this wallet" (`openFunding`, iOS `testFundingSwitchesToTheSourceFirst`): the source
 * becomes the active account before Send opens; a failed or unlanded switch opens nothing.
 */
class FundingSwitchTest {
    @Test
    fun switchesBeforeOpening() =
        runBlocking {
            var active = "a"
            val order = mutableListOf<String>()
            val select: suspend (String) -> Unit = {
                order += "select $it"
                active = it
            }
            val opened =
                switchThenOpen("b", select, { active }) {
                    order += "open from $active"
                    "send"
                }
            assertEquals("send", opened)
            assertEquals(listOf("select b", "open from b"), order)
        }

    @Test
    fun failedSwitchOpensNothing() =
        runBlocking {
            val thrown = switchThenOpen("b", { error("locked") }, { "a" }) { "send" }
            assertNull(thrown)
            val unlanded = switchThenOpen("b", { }, { "a" }) { "send" }
            assertNull(unlanded)
        }
}
