package org.bramble.wallet.design

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The extension's viewport breakpoints (iOS `BrambleBreakpoint`): `max-width: 520px` and
 * `max-height: 760px` in the side panel's onboarding stylesheet. The only place these numbers live.
 */
object BrambleBreakpoint {
    /** At or under this window width the onboarding card goes full-bleed. */
    val phoneWidth = 520.dp

    /** At or under this window height onboarding takes its compact spacing. */
    val shortHeight = 760.dp
}

/**
 * Which breakpoints the window falls under (iOS `DeviceClass`), from the window size the
 * configuration reports. A folding or multi-window resize can cross either breakpoint while the
 * activity stays alive; it arrives as a configuration change, so it is read again, not once.
 *
 * @property phone `max-width: 520px`: full-bleed onboarding, no card shadow or radius.
 * @property short `max-height: 760px`: the compact onboarding paddings.
 */
data class DeviceClass(
    val phone: Boolean,
    val short: Boolean,
) {
    /** Resolves a window's class; [regularPhone] is the default before anything is measured. */
    companion object {
        /** An ordinary phone: what a screen outside the onboarding card assumes. */
        val regularPhone = DeviceClass(phone = true, short = false)

        /** The class of a window [width] by [height]; each bound is inclusive, as `max-*` is. */
        fun resolve(
            width: Dp,
            height: Dp,
        ): DeviceClass =
            DeviceClass(
                phone = width <= BrambleBreakpoint.phoneWidth,
                short = height <= BrambleBreakpoint.shortHeight,
            )
    }
}

/** The window's [DeviceClass], provided by the onboarding card that reads it. */
val LocalDeviceClass = staticCompositionLocalOf { DeviceClass.regularPhone }
