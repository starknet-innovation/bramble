package org.bramble.wallet.send

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import org.bramble.wallet.design.BrambleLayout

/**
 * Whether a label and a value [labelWidth] and [valueWidth] wide, [gap] apart, fit side by side in
 * [available]; when not, [SendLabelValue] stacks them (iOS `ViewThatFits`).
 */
internal fun fitsSideBySide(
    labelWidth: Int,
    valueWidth: Int,
    gap: Int,
    available: Int,
): Boolean = labelWidth + gap + valueWidth <= available

/**
 * A label and its value on one line, [gap] apart and vertically centred, while both fit at their
 * natural widths; otherwise the value goes under the label with the panel's full width, so a long
 * value or a large font size wraps instead of truncating (iOS `SendLabelValue`). A stacked value
 * starts at the leading edge, or at the trailing edge when [stackedValueEnd] (the amount card's
 * Half and Max).
 */
@Composable
internal fun SendLabelValue(
    gap: Dp,
    modifier: Modifier = Modifier,
    stackedValueEnd: Boolean = false,
    label: @Composable () -> Unit,
    value: @Composable () -> Unit,
) {
    Layout({
        Box { label() }
        Box { value() }
    }, modifier) { (labelPart, valuePart), constraints ->
        val width = constraints.maxWidth
        val gapPx = gap.roundToPx()
        val valueWidth = valuePart.maxIntrinsicWidth(Constraints.Infinity)
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        if (fitsSideBySide(labelPart.maxIntrinsicWidth(Constraints.Infinity), valueWidth, gapPx, width)) {
            val v = valuePart.measure(loose)
            val l = labelPart.measure(Constraints.fixedWidth((width - v.width - gapPx).coerceAtLeast(0)))
            val height = maxOf(constraints.minHeight, l.height, v.height)
            layout(width, height) {
                l.placeRelative(0, (height - l.height) / 2)
                v.placeRelative(width - v.width, (height - v.height) / 2)
            }
        } else {
            val stackGap = BrambleLayout.rowTextGap.roundToPx()
            val l = labelPart.measure(loose)
            val v = valuePart.measure(loose)
            val height = maxOf(constraints.minHeight, l.height + stackGap + v.height)
            layout(width, height) {
                l.placeRelative(0, 0)
                v.placeRelative(if (stackedValueEnd) width - v.width else 0, l.height + stackGap)
            }
        }
    }
}
