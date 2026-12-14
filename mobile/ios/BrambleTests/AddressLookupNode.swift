@testable import Bramble
import Foundation

/// A scripted JSON-RPC node for "find by address" (`extension-address-import.jsonl`, its `find`
/// block, answered as wallet-core's `address_import_parity.rs` does): one deployed account at the
/// pasted address, whose owner each URL may answer differently, and every other contract not
/// deployed. It records which bodies reached which URL, so a test can prove where the primary and
/// witness rounds went. `offline` refuses every post; `setOwner` changes one URL's answer, and
/// `onNextPost` runs an action (a restart) as the next body arrives.
final class AddressLookupNode: RpcTransport, @unchecked Sendable {
    struct Post {
        let url: String
        let method: String
        let selector: String?
    }

    static let getOwner = "0x3ee0bfaf5b124501fef19bbd1312e71f6966d186c42eeb91d1bff729b91d1d4"
    static let getGuardian = "0x24fd89f2d8a7798e705aa5361f39154ca43e03721c05188285138f16018955d"
    private static let block = 812_345
    /// Starknet's "contract not found".
    private static let notFound = 20

    private let lock = NSLock()
    private var log: [Post] = []
    private let address: String
    private let classHash: String
    private let owners: (String) -> String
    private let offline: Bool
    private var overrides: [String: String] = [:]
    private var tap: (@Sendable () async -> Void)?

    /// `owners` names the owner key the node at a URL reports for the pasted account.
    init(address: String, classHash: String, offline: Bool = false, owners: @escaping (String) -> String) {
        self.address = address
        self.classHash = classHash
        self.offline = offline
        self.owners = owners
    }

    var posts: [Post] { lock.withLock { log } }

    /// From now on the node at `url` reports `owner` for the pasted account.
    func setOwner(_ owner: String, at url: String) { lock.withLock { overrides[url] = owner } }

    /// Runs `action` once, as the next body arrives and before it is answered.
    func onNextPost(_ action: @escaping @Sendable () async -> Void) { lock.withLock { tap = action } }

    func post(_ body: String, to url: URL, write _: Bool) async throws -> String {
        if offline { throw RpcTransportFailure.unreachable }
        let action: (@Sendable () async -> Void)? = lock.withLock {
            defer { tap = nil }
            return tap
        }
        await action?()
        let sent = try XCTJSON.object(body)
        let method = sent["method"] as? String ?? ""
        let params = sent["params"] as? [String: Any]
        let call = params?["request"] as? [String: Any]
        let selector = call?["entry_point_selector"] as? String
        lock.withLock { log.append(Post(url: url.absoluteString, method: method, selector: selector)) }
        let owner = lock.withLock { overrides[url.absoluteString] } ?? owners(url.absoluteString)
        let result: Any
        switch method {
        case "starknet_chainId":
            result = "0x534e5f4d41494e"

        case "starknet_blockHashAndNumber":
            result = ["block_hash": "0x4b1c", "block_number": Self.block] as [String: Any]

        case "starknet_getClassHashAt":
            guard (params?["contract_address"] as? String) == address else {
                return try reply(sent, ["error": ["code": Self.notFound, "message": "Contract not found"]])
            }
            result = classHash

        case "starknet_call":
            result = selector == Self.getOwner ? [owner] : ["0x0"]

        default:
            throw RpcTransportFailure.unreachable
        }
        return try reply(sent, ["result": result])
    }

    private func reply(_ sent: [String: Any], _ fields: [String: Any]) throws -> String {
        var body: [String: Any] = ["jsonrpc": "2.0", "id": sent["id"] ?? 0]
        body.merge(fields) { _, new in new }
        return String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
    }
}

/// A JSON object from text, for the stubs above.
enum XCTJSON {
    enum Failure: Error { case notAnObject }

    static func object(_ text: String) throws -> [String: Any] {
        guard let object = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
            throw Failure.notAnObject
        }
        return object
    }
}
