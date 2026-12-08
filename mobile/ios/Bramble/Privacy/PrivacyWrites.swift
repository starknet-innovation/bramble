import BrambleCore
import Foundation

/// Which STRK20 writes this build offers. Release builds take the core's `privacyCapabilities()`
/// as they are (all off until the journeys and a mainnet smoke pass, docs/privacy.md §9). A DEBUG
/// build launched with `-BrambleStrk20Writes` turns every write on (registration, shield, private
/// send and unshield), so the journeys can be built and tested before the core turns them on.
enum PrivacyWrites {
    static let argument = "-BrambleStrk20Writes"

    static var capabilities: PrivacyCapabilities {
        capabilities(arguments: ProcessInfo.processInfo.arguments)
    }

    /// Whether any write is on: only a write can leave a pending private transaction to unlock.
    static var anyWrite: Bool {
        let granted = capabilities
        return granted.canRegister || granted.canShield || granted.canSendPrivately || granted.canUnshield
    }

    static func capabilities(arguments: [String]) -> PrivacyCapabilities {
        var granted = privacyCapabilities()
        #if DEBUG
        if arguments.contains(argument) {
            granted.canRegister = true
            granted.canShield = true
            granted.canSendPrivately = true
            granted.canUnshield = true
        }
        #endif
        return granted
    }
}
