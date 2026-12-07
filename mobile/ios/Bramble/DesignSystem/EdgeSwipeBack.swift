import SwiftUI
import UIKit

/// The leading-edge back swipe for stacks that do not get the system one: onboarding's own step
/// stack, and wallet flows whose navigation bar is hidden (UIKit disables the interactive pop
/// then). The action runs once, on release; nothing changes while the finger moves.
enum EdgeSwipe {
    /// A drag must start this close to the leading edge of the screen.
    static let edge: CGFloat = 24
    /// …and travel this far, or be flicked so its predicted end travels `flick`.
    static let travel: CGFloat = 80
    static let flick: CGFloat = 160
    /// How far ahead the release velocity is projected, in seconds, for `flick`.
    static let projection: CGFloat = 0.2

    /// Whether a finished drag is a back swipe. Vertical drags (scrolling) never are.
    static func isBack(start: CGPoint, translation: CGSize, predicted: CGSize) -> Bool {
        start.x <= edge
            && abs(translation.width) > abs(translation.height)
            && (translation.width > travel || predicted.width > flick)
    }
}

extension View {
    /// Adds the back swipe when `enabled`. It is UIKit's screen-edge pan, the recognizer behind the
    /// system's own interactive pop, installed on the view controller hosting this screen. A
    /// SwiftUI drag would not do: on iOS 27 a button the finger crosses (an option card) cancels
    /// it, and a gesture-owning strip over the gutter would take scrolls and taps there too. The
    /// edge pan begins only on a horizontal move from the edge, so taps and scrolling elsewhere are
    /// untouched; once it begins it cancels the touch, so the control under the finger is not tapped.
    func edgeSwipeBack(enabled: Bool = true, action: @escaping () -> Void) -> some View {
        background(EdgePan(enabled: enabled, action: action).accessibilityHidden(true))
    }
}

private struct EdgePan: UIViewRepresentable {
    let enabled: Bool
    let action: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> Probe {
        Probe(coordinator: context.coordinator)
    }

    func updateUIView(_: Probe, context: Context) {
        context.coordinator.action = action
        context.coordinator.pan.isEnabled = enabled
    }

    static func dismantleUIView(_: Probe, coordinator: Coordinator) {
        coordinator.pan.view?.removeGestureRecognizer(coordinator.pan)
    }

    final class Coordinator: NSObject {
        let pan = UIScreenEdgePanGestureRecognizer()
        var action: (() -> Void)?

        override init() {
            super.init()
            pan.edges = .left
            pan.addTarget(self, action: #selector(changed))
        }

        @objc
        private func changed(_ pan: UIScreenEdgePanGestureRecognizer) {
            guard pan.state == .ended, let view = pan.view else { return }
            let moved = pan.translation(in: view)
            let end = pan.location(in: view)
            let velocity = pan.velocity(in: view)
            let translation = CGSize(width: moved.x, height: moved.y)
            let predicted = CGSize(
                width: moved.x + velocity.x * EdgeSwipe.projection,
                height: moved.y + velocity.y * EdgeSwipe.projection
            )
            // The edge pan only begins on a touch at the edge; its translation starts once it
            // recognises, a few points in, so the start is pinned to the edge rather than derived.
            let start = CGPoint(x: 0, y: end.y - moved.y)
            if EdgeSwipe.isBack(start: start, translation: translation, predicted: predicted) {
                action?()
            }
        }

        /// The view controller hosting this screen: a wallet flow's destination, or onboarding's
        /// root. Only its view is hit-tested while the screen is showing, so a screen under a pushed
        /// one never sees the swipe.
        func attach(from probe: UIView) {
            var responder: UIResponder? = probe
            while let next = responder, !(next is UIViewController) { responder = next.next }
            guard let host = (responder as? UIViewController)?.view, pan.view !== host else { return }
            pan.view?.removeGestureRecognizer(pan)
            host.addGestureRecognizer(pan)
        }
    }

    /// An inert view whose only job is to find the hosting view controller once it is on screen.
    final class Probe: UIView {
        private weak var coordinator: Coordinator?

        init(coordinator: Coordinator) {
            self.coordinator = coordinator
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable)
        required init?(coder _: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { coordinator?.attach(from: self) }
        }
    }
}
