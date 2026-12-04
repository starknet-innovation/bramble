import SwiftUI

/// The leading-edge back swipe for stacks that do not get the system one: onboarding's own step
/// stack, and wallet flows whose navigation bar is hidden (UIKit disables the interactive pop
/// then). The action runs once, on release; nothing changes while the finger moves.
enum EdgeSwipe {
    /// A drag must start this close to the leading edge of the screen.
    static let edge: CGFloat = 24
    /// …and travel this far, or be flicked so its predicted end travels `flick`.
    static let travel: CGFloat = 80
    static let flick: CGFloat = 160
    /// Movement before the drag is recognised at all.
    static let minimumDistance: CGFloat = 12
    /// Width of the strip that owns an edge drag. It stays clear of every control's expanded hit
    /// region: the 16pt phone gutter less a segment's 5pt band leaves 11pt.
    static let strip: CGFloat = 10

    /// Whether a finished drag is a back swipe. Vertical drags (scrolling) never are.
    static func isBack(start: CGPoint, translation: CGSize, predicted: CGSize) -> Bool {
        start.x <= edge
            && abs(translation.width) > abs(translation.height)
            && (translation.width > travel || predicted.width > flick)
    }
}

extension View {
    /// Adds the back swipe when `enabled`. A drag from the outer `EdgeSwipe.strip` belongs to a
    /// plain strip laid over the gutter: on iOS 27 a button the finger crosses (an option card)
    /// cancels a gesture on the screen behind it. A drag starting further in, up to `EdgeSwipe.edge`,
    /// is read by a simultaneous gesture, so taps and scrolling are untouched.
    func edgeSwipeBack(enabled: Bool = true, action: @escaping () -> Void) -> some View {
        let back = { (value: DragGesture.Value, fromStrip: Bool) in
            // The strip's own drags reach the screen gesture too; each is acted on once.
            guard enabled, fromStrip == (value.startLocation.x <= EdgeSwipe.strip) else { return }
            if EdgeSwipe.isBack(
                start: value.startLocation,
                translation: value.translation,
                predicted: value.predictedEndTranslation
            ) {
                action()
            }
        }
        let drag = DragGesture(minimumDistance: EdgeSwipe.minimumDistance, coordinateSpace: .global)
        return overlay(alignment: .leading) {
            if enabled {
                Color.clear
                    .frame(width: EdgeSwipe.strip)
                    .contentShape(Rectangle())
                    .gesture(drag.onEnded { back($0, true) })
                    .accessibilityHidden(true)
            }
        }
        .simultaneousGesture(drag.onEnded { back($0, false) }, including: enabled ? .all : .subviews)
    }
}
