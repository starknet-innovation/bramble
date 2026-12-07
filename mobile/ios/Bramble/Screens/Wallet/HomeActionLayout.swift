import SwiftUI

/// Keeps the Home actions in reading order while choosing the most columns their labels can fit.
struct HomeActionLayout: Layout {
    private static let wideColumns = 4
    private static let compactColumns = 2
    private let gap = BrambleMetrics.ActionRow.gap

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let grid = grid(proposedWidth: proposal.width, subviews: subviews)
        let height = grid.rowHeights.reduce(0, +) + gap * CGFloat(max(0, grid.rowHeights.count - 1))
        return CGSize(width: grid.width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        let grid = grid(proposedWidth: bounds.width, subviews: subviews)
        var rowTop = bounds.minY
        for (index, subview) in subviews.enumerated() {
            let column = index % grid.columns
            let row = index / grid.columns
            let columnLeading = bounds.minX + CGFloat(column) * (grid.cellWidth + gap)
            let height = grid.rowHeights[row]
            subview.place(
                at: CGPoint(x: columnLeading, y: rowTop),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: grid.cellWidth, height: height)
            )
            if column == grid.columns - 1 { rowTop += height + gap }
        }
    }

    private struct Grid {
        let width: CGFloat
        let columns: Int
        let cellWidth: CGFloat
        let rowHeights: [CGFloat]
    }

    private func grid(proposedWidth: CGFloat?, subviews: Subviews) -> Grid {
        let idealCell = max(BrambleHit.minimum, subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0)
        let widest = CGFloat(Self.wideColumns) * idealCell + CGFloat(Self.wideColumns - 1) * gap
        let width = proposedWidth ?? widest
        let columns = width >= widest ? Self.wideColumns : Self.compactColumns
        let cellWidth = max(0, (width - CGFloat(columns - 1) * gap) / CGFloat(columns))
        let proposal = ProposedViewSize(width: cellWidth, height: nil)
        let rowHeights = stride(from: 0, to: subviews.count, by: columns).map { first in
            subviews.dropFirst(first).prefix(columns).map { $0.sizeThatFits(proposal).height }.max() ?? 0
        }
        return Grid(width: width, columns: columns, cellWidth: cellWidth, rowHeights: rowHeights)
    }
}
