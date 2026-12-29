@testable import Bramble
import BrambleCore
import XCTest

/// A shared account's private-balance section (`MultisigStrk20Key`) over a real core on Mainnet,
/// a canned authority node, the stub relay and the scripted privacy service: create, share, drop,
/// the balance read, and the section's rules. Nothing reaches a network.
@MainActor
final class MultisigStrk20KeyTests: XCTestCase {
    private typealias Setup = MultisigStrk20Setup

    private func setup(contact: Bool = true) async throws -> Setup {
        try await MultisigStrk20Setup.make(contact: contact)
    }

    private func model(
        _ setup: Setup,
        core: WalletCore? = nil,
        rpc: RpcTransport? = nil,
        relays: RelayTransport = StubRelayTransport(events: []),
        persisted: (() -> Void)? = nil,
        publishing: @escaping (Task<NostrShareOutcome, Error>?) -> Void = { _ in
            // Untracked: no store to lock.
        }
    ) throws -> MultisigStrk20Key {
        let service = ScriptedPrivacyService(script: try script("unregistered"))
        return MultisigStrk20Key(
            core: core ?? setup.core,
            network: try mainnet(),
            multisigId: setup.multisigId,
            rpc: rpc ?? setup.node,
            relays: relays,
            privacy: (service, service),
            preferences: { TokenPreferences(persisted: nil) },
            persist: { persisted?() },
            publishing: publishing
        )
    }

    private func script(_ id: String) throws -> [String: Any] {
        let cases = try XCTUnwrap(try privacyFixture("wire", rows: ["cases"])["cases"] as? [[String: Any]])
        return try XCTUnwrap(cases.first { $0["id"] as? String == id }?["script"] as? [String: Any])
    }

    func testControlsAndLinesFollowTheExtension() {
        XCTAssertEqual(MultisigStrk20Key.controls(.absent, canWrite: true), [.create])
        XCTAssertEqual(MultisigStrk20Key.controls(.absent, canWrite: false), [])
        XCTAssertEqual(MultisigStrk20Key.controls(.held, canWrite: true), [.share, .drop])
        XCTAssertEqual(MultisigStrk20Key.controls(.held, canWrite: false), [.drop])
        XCTAssertEqual(MultisigStrk20Key.controls(.conflict, canWrite: true), [.drop])
        XCTAssertNil(MultisigStrk20Key.line(.absent, dropArmed: false))
        XCTAssertEqual(MultisigStrk20Key.line(.held, dropArmed: false), "This wallet holds the viewing key.")
        XCTAssertEqual(
            MultisigStrk20Key.line(.conflict, dropArmed: false),
            "A co-owner sent a different viewing key. This wallet kept its own."
        )
        XCTAssertEqual(MultisigStrk20Key.line(.held, dropArmed: true), MultisigSetupCopy.strk20DropPrompt)
    }

    func testSectionShowsOnAPoolNetworkWhenItCanActOrAKeyExists() {
        XCTAssertFalse(MultisigStrk20Key.shows(.ready(.held), network: .sepolia, canWrite: true))
        XCTAssertTrue(MultisigStrk20Key.shows(.loading, network: .mainnet, canWrite: true))
        XCTAssertFalse(MultisigStrk20Key.shows(.loading, network: .mainnet, canWrite: false))
        XCTAssertFalse(MultisigStrk20Key.shows(.ready(.absent), network: .mainnet, canWrite: false))
        XCTAssertTrue(MultisigStrk20Key.shows(.ready(.conflict), network: .mainnet, canWrite: false))
        XCTAssertTrue(MultisigStrk20Key.shows(.ready(.held), network: .mainnet, canWrite: false))
    }

    func testCreateThenReadThenShareThenDrop() async throws {
        let setup = try await setup()
        var saves = 0
        let model = try model(setup) { saves += 1 }
        await model.load()
        XCTAssertEqual(model.phase, .ready(.absent))
        XCTAssertEqual(model.balances.reading, .idle)

        model.create()
        await model.task?.value
        XCTAssertEqual(model.phase, .ready(.held))
        XCTAssertFalse(model.failed, model.result ?? "")
        XCTAssertEqual(model.balances.reading, .settled(registration: .unregistered))
        XCTAssertEqual(saves, 1, "a finished read saves the token preferences")

        model.share()
        await model.task?.value
        XCTAssertFalse(model.failed, model.result ?? "")
        XCTAssertEqual(model.result, "Shared securely with 1 co-signer")

        model.drop()
        XCTAssertTrue(model.dropArmed)
        XCTAssertNil(model.busy, "arming does no work")
        XCTAssertEqual(try setup.core.multisigStrk20KeyStatus(multisigId: setup.multisigId), .held)
        model.drop()
        await model.task?.value
        XCTAssertFalse(model.dropArmed)
        XCTAssertEqual(model.phase, .ready(.absent))
        XCTAssertEqual(model.result, "This wallet forgot the viewing key.")
        XCTAssertEqual(model.balances.reading, .idle, "no key, no balances")
    }

    /// The co-owner's sync stores the shared key, and their section then reads with it.
    func testACoOwnersSyncReceivesTheSharedKey() async throws {
        let setup = try await setup()
        let relay = RecordingRelay()
        let sender = try model(setup, relays: relay)
        sender.create()
        await sender.task?.value
        sender.share()
        await sender.task?.value
        XCTAssertEqual(relay.events.count, 1, sender.result ?? "")

        let theirs = try model(setup, core: setup.coOwner)
        await theirs.load()
        XCTAssertEqual(theirs.phase, .ready(.absent))
        let coOwner = setup.coOwner, id = setup.multisigId
        let plan = try coOwner.coordinationSyncBegin(multisigId: id, now: UInt64(Date().timeIntervalSince1970))
        StubRelayTransport(events: relay.events).sync(plan, policy: try coOwner.relayPolicy())
        var step = try coOwner.coordinationSyncOpen(plan: plan, tokens: TokenPreferences(persisted: nil))
        while case let .read(read) = step {
            _ = try await ChainReads.multisig(on: mainnet(), via: setup.node) { read } status: { $0.status() }
            step = try coOwner.coordinationSyncImport(plan: plan, read: read)
        }
        await theirs.load()
        XCTAssertEqual(theirs.phase, .ready(.held))
        XCTAssertEqual(theirs.balances.reading, .settled(registration: .unregistered))
    }

    /// A share's publish is handed to the store's lock-cancel while it runs, then released.
    func testShareHandsItsPublishToTheLockCancel() async throws {
        let setup = try await setup()
        var handed: [Bool] = []
        let model = try model(setup) { handed.append($0 != nil) }
        model.create()
        await model.task?.value
        XCTAssertEqual(handed, [], "only a share publishes")
        model.share()
        await model.task?.value
        XCTAssertEqual(handed, [true, false])
        XCTAssertFalse(model.failed, model.result ?? "")
    }

    func testShareWithoutASavedCoOwnerIsRefused() async throws {
        let setup = try await setup(contact: false)
        let model = try model(setup)
        model.create()
        await model.task?.value
        model.share()
        await model.task?.value
        XCTAssertTrue(model.failed)
        // The core's refusal, through the extension's friendly-error table.
        XCTAssertEqual(model.result, "Save a co-signer's wallet card before sharing securely.")
        XCTAssertEqual(model.phase, .ready(.held))
    }

    func testUnreachableChainRefusesCreateWithTheExtensionsCopy() async throws {
        let setup = try await setup()
        let model = try model(setup, rpc: UnreachableNode())
        model.create()
        await model.task?.value
        XCTAssertTrue(model.failed)
        XCTAssertEqual(model.result, CoordinationStore.authorityUnverified)
        XCTAssertEqual(model.phase, .ready(.absent))
    }

    func testAKeyReadWithoutAChainFailsTheBalancesAndALockFailsTheStatus() async throws {
        let setup = try await setup()
        try await setup.core.createMultisigStrk20Key(
            multisigId: setup.multisigId,
            read: ChainReads.multisig(on: mainnet(), via: setup.node) {
                try setup.core.multisigStrk20AuthorityRead(multisigId: setup.multisigId)
            } status: { $0.status() }
        )
        let offline = try model(setup, rpc: UnreachableNode())
        await offline.load()
        XCTAssertEqual(offline.phase, .ready(.held))
        XCTAssertEqual(offline.balances.reading, .failed)
        setup.core.lock()
        await offline.load()
        XCTAssertEqual(offline.phase, .failed)
    }
}

/// A real core on Mainnet watching `0x123` with a co-owner's wallet (shared by the multisig STRK20 suites).
@MainActor
struct MultisigStrk20Setup {
    static let multisigAddress = "0x123"
    /// The BIP-39 test vector phrase: a co-owner other than the published wallet.
    static let coOwnerPhrase = Array(repeating: "abandon", count: abandonWords).joined(separator: " ") + " about"
    private static let abandonWords = 11

    let core: WalletCore
    let multisigId: String
    let node: AuthorityNode
    /// The other signer's wallet: the multisig is watched there, this wallet saved as a contact.
    let coOwner: WalletCore
    /// Each wallet's vault record that signs for the multisig.
    var ownSigner = ""
    var coOwnerSigner = ""

    /// This wallet's Mainnet account and a co-owner's as the `threshold`-of-2 signers of `0x123`, the
    /// co-owner saved as a contact with their wallet card's Nostr key when `contact` is true (each
    /// saves the other).
    static func make(contact: Bool = true, threshold: Int = 1) async throws -> Self {
        let walletCore = try unlockedCore()
        let own = try XCTUnwrap(try walletCore.ensureNetworkAccount(network: .mainnet))
        let coOwnerCore = try WalletCore(
            dataDir: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path,
            clock: DeviceClock()
        )
        try coOwnerCore.importWallet(password: testPassword, phrase: Self.coOwnerPhrase)
        let other = try XCTUnwrap(try coOwnerCore.restoreRecoveredAccounts(network: .mainnet, selections: [
            RecoverySelection(family: .openZeppelin, accountIndex: 0, classHash: nil)
        ]).first)
        let guids = try [own.publicKey, other.publicKey].map { try argentSignerGuid(publicKey: $0) }
        let authority = AuthorityNode(guids: guids.sorted(by: Self.feltOrder), threshold: threshold)
        // Contacts first: a saved record keeps its signer keys only when every GUID resolves.
        _ = try coOwnerCore.saveContact(
            network: .mainnet,
            label: "Co-owner",
            address: own.address,
            publicKeyX: own.publicKey,
            nostrPublicKey: try walletCore.nostrPublicKey()
        )
        if contact {
            _ = try walletCore.saveContact(
                network: .mainnet,
                label: "Co-owner",
                address: other.address,
                publicKeyX: other.publicKey,
                nostrPublicKey: try coOwnerCore.nostrPublicKey()
            )
        }
        // wallet-core v0.20.0 gates every multisig STRK20 write on the capabilities, shipped off.
        for each in [walletCore, coOwnerCore] {
            try each.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        }
        let read = try await ChainReads.authority(of: Self.multisigAddress, on: try mainnet(), via: authority)
        let record = try walletCore.addMultisig(read: read, signers: nil)
        let theirs = try await ChainReads.authority(of: Self.multisigAddress, on: try mainnet(), via: authority)
        _ = try coOwnerCore.addMultisig(read: theirs, signers: nil)
        return Self(
            core: walletCore,
            multisigId: record.id,
            node: authority,
            coOwner: coOwnerCore,
            ownSigner: own.id,
            coOwnerSigner: other.id
        )
    }

    static func feltOrder(_ lhs: String, _ rhs: String) -> Bool {
        let (left, right) = (lhs.dropFirst("0x".count).drop { $0 == "0" }, rhs.dropFirst("0x".count).drop { $0 == "0" })
        return left.count == right.count ? left < right : left.count < right.count
    }
}

/// Answers a multisig authority read for any address on Mainnet: the pinned class, `threshold`,
/// and `guids` as the signers; a nonce read answers zero.
struct AuthorityNode: RpcTransport {
    /// The pinned Argent Multisig 0.2 class the authority read checks.
    private static let argentClass = "0x07aeca3456816e3b833506d7cc5c1313d371fbdb0ae95ee70af72a4ddbf42594"
    private static let mainnetChainId = "0x534e5f4d41494e"
    /// Any block number the read pins to.
    private static let blockNumber = 7
    private static let block: [String: Any] = ["block_hash": "0xb10c", "block_number": blockNumber]
    private static let hexRadix = 16

    let guids: [String]
    var threshold = 1

    func post(_ body: String, to _: URL, write _: Bool) throws -> String {
        let request = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] ?? [:]
        let id = request["id"] as? Int ?? 0
        let selector = ((request["params"] as? [String: Any])?["request"] as? [String: Any])?["entry_point_selector"]
            as? String ?? ""
        let result: Any = switch request["method"] as? String {
        case "starknet_chainId":
            Self.mainnetChainId

        case "starknet_blockHashAndNumber":
            Self.block

        case "starknet_getClassHashAt":
            Self.argentClass

        case "starknet_getNonce":
            "0x0"

        default:
            // `get_threshold` (selector 0x1753…), else `get_signer_guids` as a length-prefixed array.
            selector.hasPrefix("0x1753")
                ? ["0x\(String(threshold, radix: Self.hexRadix))"]
                : ["0x\(String(guids.count, radix: Self.hexRadix))"] + guids
        }
        let data = try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id, "result": result])
        return String(decoding: data, as: UTF8.self)
    }
}

struct UnreachableNode: RpcTransport {
    func post(_: String, to _: URL, write _: Bool) throws -> String { throw URLError(.notConnectedToInternet) }
}

/// The stub relay's publish, keeping each event it accepted for a co-owner's sync.
final class RecordingRelay: RelayTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: [String] = []

    var events: [String] { lock.withLock { kept } }

    func sync(_: NostrSyncPlan, policy _: RelayPolicy) {
        // Only the publish is recorded.
    }

    func publish(_ plan: NostrPublishPlan, policy: RelayPolicy) {
        StubRelayTransport(events: []).publish(plan, policy: policy)
        let accepted = plan.eventFrames().compactMap { frame -> String? in
            guard let parts = try? JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [Any],
                  let event = parts.last,
                  let data = try? JSONSerialization.data(withJSONObject: event) else { return nil }
            return String(decoding: data, as: UTF8.self)
        }
        lock.withLock { kept = accepted }
    }
}
