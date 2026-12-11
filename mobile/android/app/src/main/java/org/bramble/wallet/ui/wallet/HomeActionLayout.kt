package org.bramble.wallet.ui.wallet

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import org.bramble.wallet.design.BrambleControl
import org.bramble.wallet.design.BrambleSpace

private const val WIDE_COLUMNS = 4
private const val COMPACT_COLUMNS = 2

/**
 * How many columns Home's actions take (iOS `HomeActionLayout`): four when a cell as wide as the
 * widest label (never under the minimum hit) fits four across [width] with [gap]s between, two
 * otherwise. A narrow window or a large font size drops to two rather than truncating a label.
 */
internal fun homeActionColumns(
    width: Int,
    idealCell: Int,
    gap: Int,
): Int = if (width >= WIDE_COLUMNS * idealCell + (WIDE_COLUMNS - 1) * gap) WIDE_COLUMNS else COMPACT_COLUMNS

/**
 * `.action-row`'s tiles in reading order, in [homeActionColumns] equal columns; each row is as tall
 * as its tallest tile, so a wrapped label never leaves its neighbours short.
 */
@Composable
internal fun HomeActionLayout(content: @Composable () -> Unit) {
    Layout(content, Modifier) { measurables, constraints ->
        val gap = BrambleSpace.md.roundToPx()
        val widestLabel = measurables.maxOfOrNull { it.maxIntrinsicWidth(Constraints.Infinity) } ?: 0
        val idealCell = maxOf(BrambleControl.hit.roundToPx(), widestLabel)
        val widest = WIDE_COLUMNS * idealCell + (WIDE_COLUMNS - 1) * gap
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else widest
        val columns = homeActionColumns(width, idealCell, gap)
        val cell = ((width - (columns - 1) * gap) / columns).coerceAtLeast(0)
        val rows =
            measurables.chunked(columns).map { row ->
                val height = row.maxOf { it.minIntrinsicHeight(cell) }
                row.map { it.measure(Constraints.fixed(cell, height)) }
            }
        val height = rows.sumOf { row -> row.maxOf { it.height } } + gap * (rows.size - 1).coerceAtLeast(0)
        layout(width, height) {
            var top = 0
            rows.forEach { row ->
                row.forEachIndexed { column, tile -> tile.placeRelative(column * (cell + gap), top) }
                top += row.maxOf { it.height } + gap
            }
        }
    }
}
