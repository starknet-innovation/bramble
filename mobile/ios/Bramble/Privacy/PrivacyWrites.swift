import BrambleCore
import Foundation

/// Which STRK20 writes this build offers. Release builds take the core's `privacyCapabilities()`
/// as they are (all off until the journeys and a mainnet smoke pass, docs/privacy.md §9). A DEBUG
/// build launched with `-BrambleStrk20Writes` turns registration and shield on, so the journeys
/// can be built and tested before the core turns them on; private send and unshield stay as the
/// core says, since no screen drives them yet.
enum PrivacyWrites {
    static let argument = "-BrambleStrk20Writes"

    static var capabilities: PrivacyCapabilities {
        capabilities(arguments: ProcessInfo.processInfo.arguments)
    }

    static func capabilities(arguments: [String]) -> PrivacyCapabilities {
        var granted = privacyCapabilities()
        #if DEBUG
        if arguments.contains(argument) {
            granted.canRegister = true
            granted.canShield = true
        }
        #endif
        return granted
    }
}
