import BrambleCore
import Foundation

/// Which STRK20 writes this build offers: the app core's `strk20Capabilities()`, which the core's
/// own write entries enforce, so a screen never offers a write the core refuses. Release builds
/// take them as the core ships them (all off until the journeys and a mainnet smoke pass,
/// docs/privacy.md §9). A DEBUG build launched with `-BrambleStrk20Writes` turns every write on in
/// the core (registration, shield, private send and unshield), so the journeys can be built and
/// tested before the core turns them on; a release core refuses the override.
enum PrivacyWrites {
    static let argument = "-BrambleStrk20Writes"

    static let all = PrivacyCapabilities(canRegister: true, canShield: true, canSendPrivately: true, canUnshield: true)

    /// The app's core, set once at launch by `install`. Nil only in unit tests that never install
    /// one, where the shipped capabilities apply.
    nonisolated(unsafe) private(set) static var core: WalletCore?

    static var capabilities: PrivacyCapabilities {
        core?.strk20Capabilities() ?? privacyCapabilities()
    }

    /// Whether any write is on: only a write can leave a pending private transaction to unlock.
    static var anyWrite: Bool {
        let granted = capabilities
        return granted.canRegister || granted.canShield || granted.canSendPrivately || granted.canUnshield
    }

    /// Makes `core` the one screens read, after `apply`.
    static func install(_ core: WalletCore, arguments: [String] = ProcessInfo.processInfo.arguments) throws {
        try apply(to: core, arguments: arguments)
        Self.core = core
    }

    /// The DEBUG switch: when `arguments` carry it, turns every write on in `core`. Throws when the
    /// core refuses the override (a release core).
    static func apply(to core: WalletCore, arguments: [String]) throws {
        #if DEBUG
        if arguments.contains(argument) { try core.debugSetPrivacyCapabilities(capabilities: all) }
        #endif
    }
}
