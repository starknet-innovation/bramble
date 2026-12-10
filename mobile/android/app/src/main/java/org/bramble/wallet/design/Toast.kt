package org.bramble.wallet.design

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.core.animate
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlin.math.abs

/** How long a toast stays up, as the iOS `ToastHost`: errors stay longer than confirmations. */
fun toastLifetimeMs(positive: Boolean): Long = if (positive) BrambleToast.successMs else BrambleToast.errorMs

/** iOS `BrambleHaptic.error` on an error toast: `REJECT` where the platform has it (API 30). */
internal fun View.errorHaptic() {
    val rejectAvailable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    performHapticFeedback(if (rejectAvailable) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS)
}

/**
 * The iOS toast's swipe: follows a horizontal drag, fading over [BrambleToast.swipeFade], and calls
 * [dismiss] (with iOS `BrambleHaptic.dismiss`, a light tick) on a release past the extension's
 * distance or speed; a shorter, slower drag springs back. A new non-null [key] (the next toast)
 * resets the offset; null leaves it, so a swiped toast leaves from where it was let go.
 */
@Composable
fun Modifier.swipeToDismiss(
    key: Any?,
    dismiss: () -> Unit,
): Modifier {
    val density = LocalDensity.current
    val view = LocalView.current
    var dragX by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(key) { if (key != null) dragX = 0f }
    val fadePx = with(density) { BrambleToast.swipeFade.toPx() }
    val distancePx = with(density) { BrambleToast.swipeDistance.toPx() }
    return graphicsLayer {
        translationX = dragX
        alpha = (1 - abs(dragX) / fadePx).coerceAtLeast(0f)
    }.draggable(
        rememberDraggableState { dragX += it },
        Orientation.Horizontal,
        onDragStopped = { pxPerSecond ->
            // Compose reports px/s; the extension's threshold is px/ms, read here as dp/ms.
            val dpPerMs = abs(pxPerSecond) / density.density / MS_PER_SECOND
            if (dpPerMs > BrambleToast.swipeVelocity || abs(dragX) > distancePx) {
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                dismiss()
            } else {
                animate(dragX, 0f, animationSpec = brambleTween(BrambleMotion.toastMs)) { value, _ -> dragX = value }
            }
        },
    )
}

private const val MS_PER_SECOND = 1_000f

/**
 * `.toast`: a raised panel with a tinted icon tile. Drawn inside the activity window (never a
 * `Popup`), so it inherits `FLAG_SECURE` without extra work; announced as a polite live region.
 */
@Composable
fun Toast(
    message: String,
    positive: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val skin = LocalSkin.current
    val shape = RoundedCornerShape(BrambleRadius.lg)
    Row(
        modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
            .brambleShadow(BrambleShadow.lg, shape)
            .background(skin.panel, shape)
            .padding(BrambleLayout.toastPadding),
        horizontalArrangement = Arrangement.spacedBy(BrambleSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(BrambleLayout.toastChip)
                .background(if (positive) skin.positiveSoft else skin.dangerSoft, RoundedCornerShape(BrambleRadius.sm)),
            contentAlignment = Alignment.Center,
        ) {
            BrambleIcon(
                if (positive) BrambleIconName.CHECK else BrambleIconName.ALERT,
                if (positive) skin.positive else skin.danger,
            )
        }
        Text(
            message,
            color = skin.text,
            style = textStyle(BrambleTypeScale.body, BrambleWeight.semibold),
            modifier = Modifier.weight(1f),
        )
    }
}
