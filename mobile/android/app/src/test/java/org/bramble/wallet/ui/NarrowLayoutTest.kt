package org.bramble.wallet.ui

import androidx.compose.ui.unit.dp
import org.bramble.wallet.design.BrambleBreakpoint
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.DeviceClass
import org.bramble.wallet.send.fitsSideBySide
import org.bramble.wallet.ui.onboarding.onboardingInsets
import org.bramble.wallet.ui.wallet.homeActionColumns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The layout decisions behind narrow windows (a folding phone's cover screen, split screen, large
 * font sizes), matching iOS: Home's action columns, Send's label/value stacking, and the onboarding
 * breakpoints the extension's stylesheet sets.
 */
class NarrowLayoutTest {
    @Test
    fun homeActionsDropToTwoColumns() {
        // Four 70px cells and three 12px gaps need 316px.
        assertEquals(4, homeActionColumns(width = 316, idealCell = 70, gap = 12))
        assertEquals(2, homeActionColumns(width = 315, idealCell = 70, gap = 12))
    }

    @Test
    fun labelAndValueStackWhenTight() {
        assertTrue(fitsSideBySide(labelWidth = 60, valueWidth = 100, gap = 8, available = 168))
        assertFalse(fitsSideBySide(labelWidth = 60, valueWidth = 100, gap = 8, available = 167))
    }

    @Test
    fun breakpointsAreInclusive() {
        assertEquals(
            DeviceClass(phone = true, short = true),
            DeviceClass.resolve(BrambleBreakpoint.phoneWidth, BrambleBreakpoint.shortHeight),
        )
        assertEquals(DeviceClass(phone = false, short = false), DeviceClass.resolve(521.dp, 761.dp))
        // A typical phone: phone width, but tall enough for the base spacing.
        assertEquals(DeviceClass.regularPhone, DeviceClass.resolve(412.dp, 915.dp))
    }

    @Test
    fun onboardingInsetsFollowClass() {
        val phone = onboardingInsets(DeviceClass(phone = true, short = false))
        val wide = onboardingInsets(DeviceClass(phone = false, short = false))
        val short = onboardingInsets(DeviceClass(phone = true, short = true))
        assertEquals(BrambleLayout.onboardingGutterPhone, phone.gutter)
        assertEquals(BrambleLayout.onboardingGutter, wide.gutter)
        assertEquals(BrambleLayout.onboardingFoot, phone.foot)
        assertEquals(BrambleLayout.onboardingFootShort, short.foot)
        assertTrue(short.headTopWithBack < phone.headTopWithBack)
        assertTrue(short.headBottom < phone.headBottom)
    }
}
