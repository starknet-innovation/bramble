@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// One case of `extension-strk20-shadow-ops.jsonl` (Bramble #1218): the extension's shadow account
/// read or sweep against a scripted node, with every RPC body it sent and the reply it got.
struct ShadowCase {
    let json: [String: Any]

    static func named(_ id: String) throws -> Self {
        let url = try XCTUnwrap(
            Bundle(for: ShadowSweepTests.self).url(forResource: "extension-strk20-shadow-ops", withExtension: "jsonl")
        )
        let lines = try String(contentsOf: url, encoding: .utf8).split(separator: "\n")
        let cases = lines.compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
        return try Self(json: XCTUnwrap(cases.first { $0["id"] as? String == id }))
    }

    var rpc: [[String: Any]] { json["rpc"] as? [[String: Any]] ?? [] }
    var response: [String: Any] { json["response"] as? [String: Any] ?? [:] }

    /// The extension's answer to a balance read: its listed accounts.
    var accounts: [[String: Any]] {
        (response["strk20ShadowAccountBalances"] as? [String: Any])?["accounts"] as? [[String: Any]] ?? []
    }

    /// The extension's review sentences for a sweep.
    var summaries: [String] {
        (response["strk20Preparation"] as? [String: Any])?["summaries"] as? [String] ?? []
    }
}

/// The case's node: a shadow read is answered with the recorded reply to the same call. The first
/// calldata word of `get_shadow_accounts`, the scope's partial commitment, is left out of the match:
/// it comes from the viewing key, which differs between the extension's capture account and this
/// wallet's. A `balanceOf` of a scripted shadow address the case never read (a token this wallet
/// tracks and the capture did not) holds nothing. Anything else goes to `fallback`, or fails.
final class ShadowNode: RpcTransport, @unchecked Sendable {
    private let replies: [String: String]
    private let fallback: RpcTransport?
    private let lock = NSLock()
    private var shadowReads = 0

    init(_ shadow: ShadowCase, fallback: RpcTransport? = nil) {
        var recorded: [String: String] = [:]
        for exchange in shadow.rpc {
            guard let body = exchange["body"] as? String, let reply = exchange["reply"] as? String,
                  let key = Self.key(body) else { continue }
            recorded[key] = reply
        }
        replies = recorded
        self.fallback = fallback
    }

    /// How many shadow reads (anonymizer and shadow balances) were answered.
    var answered: Int { lock.withLock { shadowReads } }

    func post(_ body: String, to url: URL, write: Bool) async throws -> String {
        let request = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] ?? [:]
        let id = request["id"] ?? 0
        if let key = Self.key(body), let reply = replies[key] {
            lock.withLock { shadowReads += 1 }
            return try Self.reply(reply, id: id)
        }
        if let call = Self.call(request), call.selector == Self.balanceOf,
           call.calldata.first?.hasPrefix("0x5ad0") == true {
            lock.withLock { shadowReads += 1 }
            return try Self.reply(#"{"jsonrpc":"2.0","id":0,"result":["0x0","0x0"]}"#, id: id)
        }
        if let fallback { return try await fallback.post(body, to: url, write: write) }
        if request["method"] as? String == "starknet_chainId" {
            return try Self.reply(#"{"jsonrpc":"2.0","id":0,"result":"0x534e5f4d41494e"}"#, id: id)
        }
        throw URLError(.cannotConnectToHost)
    }

    private static let balanceOf = "0x2e4263afad30923c891518314c3c95dbe830a16874e8abc5777a9a20b54c76e"
    private static let getShadowAccounts = "0x21108f52038fd171399fadd200a5243018cee55ae27e6a44e948df18d4b779f"

    private struct Call {
        let contract: String
        let selector: String
        let calldata: [String]
    }

    private static func call(_ request: [String: Any]) -> Call? {
        guard request["method"] as? String == "starknet_call",
              let params = request["params"] as? [String: Any],
              let call = params["request"] as? [String: Any],
              let contract = call["contract_address"] as? String,
              let selector = call["entry_point_selector"] as? String,
              let calldata = call["calldata"] as? [String] else { return nil }
        return Call(contract: contract, selector: selector, calldata: calldata)
    }

    /// The call a body makes, without the commitment and the JSON-RPC id.
    private static func key(_ body: String) -> String? {
        guard let request = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
              let call = call(request), call.selector == getShadowAccounts || call.selector == balanceOf
        else { return nil }
        let words = call.selector == getShadowAccounts ? Array(call.calldata.dropFirst()) : call.calldata
        return ([canonical(call.contract), call.selector] + words.map(canonical)).joined(separator: ",")
    }

    private static func canonical(_ felt: String) -> String {
        let digits = felt.lowercased().replacingOccurrences(of: "0x", with: "")
        let trimmed = digits.drop { $0 == "0" }
        return "0x" + (trimmed.isEmpty ? "0" : trimmed)
    }

    private static func reply(_ text: String, id: Any) throws -> String {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        object["id"] = id
        return try XCTUnwrap(String(bytes: JSONSerialization.data(withJSONObject: object), encoding: .utf8))
    }
}
