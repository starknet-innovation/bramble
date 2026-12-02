#if DEBUG
import BrambleCore
import Foundation

/// A canned privacy service and pool node for UI tests, selected with
/// `-BramblePrivacyFixture <scenario>` on a DEBUG build. It answers the discovery POSTs and the
/// chain-id and `get_fee_amount` reads, never contacts a network, and never sees a write (the
/// privacy read plan has none; a write would be refused and counted).
///
/// It also answers a STRK20 proof session (registration, shield) up to its review: the proving
/// block and readiness reads, the pool's registration key and nonce, public balances, outgoing
/// and incoming discovery, and a scripted prover reply the core accepts (as wallet-core's
/// `strk20_proof_session.rs` scripts it). Reads it does not model go to the send fixture node
/// (`FixtureTransport`, `ready`), so a review can quote its fee offline.
///
/// It answers a private send or unshield (`Strk20SpendSession`) too: the pool keys (this account's
/// real one, `ownPoolKey`, so the core takes it as registered; any other address as registered
/// elsewhere), the private STRK note that pays the pool fee, and the paymaster's quote and execute.
/// Its price reads go unanswered, so the review falls back to the fee in STRK.
///
/// Scenarios: `registered` (0.5 ETH and 20 STRK private), `foreign` (registered under a key that
/// is not this account's), `unregistered`, `service-failed` (HTTP 500), and `offline` (every
/// request fails; used whenever only `-uiTestOfflineFixtures` is given).
struct FixturePrivacyTransport: PrivacyTransport, RpcTransport, PortfolioTransport {
    /// HTTP statuses the canned service answers with.
    private static let statusOK = 200
    private static let statusServerError = 500
    /// The block number of the recorded note.
    private static let noteBlockNumber = 7
    /// JSON-RPC "method not found", the error every write receives.
    private static let methodNotFoundCode = -32_601

    let scenario: String

    static var launchScenario: String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-BramblePrivacyFixture"),
              index + 1 < arguments.count else { return nil }
        return arguments[index + 1]
    }

    /// Writes this process's fixture has received (always refused, always zero in practice).
    static let writes = FixtureTransport.WriteCounter()

    /// The bundled Mainnet pool (`generated/privacy.json`).
    static let pool = "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a"
    /// Where the proving-block wait finds the tip, ten blocks past the block it proves at.
    private static let tip = 7_010
    /// The block the proof is made at (`STRK20_MATURITY.depth`, 10, below the tip).
    private static let provingBlock = 7_000
    /// Every public balance the fixture reports: 1,000 tokens at 18 decimals, as a u256.
    private static let publicBalance = ["0x3635c9adc5dea00000", "0x0"]

    private static let sender = "0x3fa78c2861131190760b151f3ee110f473940eca3fec8cc423ecc307b5241a3"
    private static let eth = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7"
    private static let strk = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d"
    /// The published parity phrase's first Mainnet account and its STRK20 public key in the pool,
    /// derived once with wallet-core's `testing::strk20_viewing_public_key` (v0.12.0).
    private static let ownAccount = "0x208361e3911b1d93a704400b88e7e53a89171fce64dbb48f8479e4f44b398d9"
    private static let ownPoolKey = "0x486e390c5f5acfc53d256ea63b101dcf165af422bdc56bb5ea829ee1507a459"
    /// The pool fee the fixture reads (6 STRK), which the relay's fee withdrawal equals.
    private static let poolFee = "0x53444835ec580000"

    /// A spend's price read: unanswered, never on the network.
    func perform(_: HttpRequest) -> HttpOutcome {
        HttpOutcome(status: 0, retryAfter: nil, body: nil, timedOut: false)
    }

    func post(_ body: Data, to url: URL) throws -> (status: Int, body: Data) {
        if scenario == "offline" { throw URLError(.notConnectedToInternet) }
        if scenario == "service-failed" { return (Self.statusServerError, Data("internal".utf8)) }
        if url.path.hasSuffix("/prover") { return (Self.statusOK, try Self.proved(request: body)) }
        if url.path.hasSuffix("/paymaster") { return (Self.statusOK, try Self.relayed(request: body)) }
        let reply: [String: Any]
        if url.path.hasSuffix("/v1/sync/outgoing_state") {
            reply = [
                "block_ref": Self.provingBlock, "channels": [], "subchannels": [],
                "cursor": ["channel_discovery_complete": true, "total_n_channels": 0]
            ]
        } else if url.path.hasSuffix("/v1/sync/preflight_check") {
            reply = [
                "block_ref": "0x1",
                "sender_registered": scenario == "registered" || scenario == "foreign",
                "channel_exists": false,
                "subchannel_exists": false
            ]
        } else {
            let note: [String: Any] = [
                "sender_addr": Self.sender, "token": Self.eth, "index": 0, "note_id": "0x1",
                "amount": "500000000000000000", "salt": "1", "block_number": Self.noteBlockNumber
            ]
            var strkNote = note
            strkNote["token"] = Self.strk
            strkNote["index"] = 1
            strkNote["note_id"] = "0x2"
            strkNote["amount"] = "20000000000000000000"
            reply = [
                "block_ref": "0x1",
                "channels": [["channel_key": "0x77", "sender_addr": Self.sender]],
                "subchannels": [], "notes": [note, strkNote],
                "cursor": ["channel_discovery_complete": true]
            ]
        }
        return (Self.statusOK, try JSONSerialization.data(withJSONObject: reply))
    }

    func post(_ body: String, to _: URL, write: Bool) throws -> String {
        if scenario == "offline" { throw URLError(.notConnectedToInternet) }
        let request = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] ?? [:]
        let id = request["id"] as? UInt64 ?? 0
        var reply: [String: Any] = ["jsonrpc": "2.0", "id": id]
        switch request["method"] as? String {
        case "starknet_chainId":
            reply["result"] = "0x534e5f4d41494e"

        case "starknet_call":
            let params = request["params"] as? [String: Any] ?? [:]
            reply["result"] = Self.call(params, scenario: scenario)

        case "starknet_blockNumber":
            reply["result"] = Self.tip

        case "starknet_getClassHashAt" where (request["params"] as? [String: Any])?["block_id"] is [String: Any]:
            // The readiness read at the proving block: the account's class is there.
            reply["result"] = "0x123"

        case "starknet_getNonce" where Self.isPool(request["params"]):
            reply["result"] = "0x2a"

        default:
            if !write, let answer = try? FixtureTransport(state: .ready).post(body, to: Self.readyNode, write: false) {
                return answer
            }
            if write { Self.writes.increment() }
            reply["error"] = ["code": Self.methodNotFoundCode, "message": "The privacy fixture never broadcasts"]
        }
        let data = try JSONSerialization.data(withJSONObject: reply)
        // JSONSerialization always writes UTF-8, so this never throws in practice.
        guard let text = String(bytes: data, encoding: .utf8) else { throw CocoaError(.coderInvalidValue) }
        return text
    }

    /// The send fixture node answers reads this one does not model (nonce, fee estimate).
    private static let readyNode = URL(string: RpcFixtures.chainIds.first { $0.value == "0x534e5f4d41494e" }?.key ?? "")
        ?? URL(fileURLWithPath: "/")

    private static func isPool(_ params: Any?) -> Bool {
        let fields = params as? [String: Any]
        let call = fields?["request"] as? [String: Any]
        let address = (fields?["contract_address"] ?? call?["contract_address"]) as? String
        return address.map { digits($0) == digits(pool) } ?? false
    }

    /// A felt's hex digits without `0x` or leading zeros, for comparing addresses.
    private static func digits(_ felt: String) -> Substring {
        felt.lowercased().dropFirst("0x".count).drop { $0 == "0" }
    }

    /// A `starknet_call`: the pool's registration key (zero until registered; this account's own
    /// key when `registered`) and fee, or a token's public balance.
    private static func call(_ params: [String: Any], scenario: String) -> [String] {
        let request = params["request"] as? [String: Any] ?? [:]
        guard isPool(params) else { return publicBalance }
        let calldata = request["calldata"] as? [String] ?? []
        guard let address = calldata.first else { return [poolFee] }
        switch scenario {
        case "registered":
            return [digits(address) == digits(ownAccount) ? ownPoolKey : "0x456"]

        case "foreign":
            return ["0x7"]

        default:
            return ["0x0"]
        }
    }

    /// The paymaster: a quote whose fee withdrawal is the pool fee in STRK, or an execute's hash.
    private static func relayed(request body: Data) throws -> Data {
        let request = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        let params = request["params"] as? [String: Any] ?? [:]
        let result: [String: Any] = if request["method"] as? String == "paymaster_executeTransaction" {
            ["transaction_hash": "0xabc"]
        } else {
            [
                "type": "apply_action",
                "parameters": params["parameters"] ?? [:],
                "fee": [
                    "estimated_fee_in_strk": "0x1", "gas_token_price_in_strk": "0x2", "suggested_max_fee_in_strk": "0x3"
                ],
                "fee_action": ["amount": poolFee, "recipient": "0x789", "token": strk, "type": "withdraw"]
            ]
        }
        let reply: [String: Any] = ["jsonrpc": "2.0", "id": request["id"] ?? 0, "result": result]
        return try JSONSerialization.data(withJSONObject: reply)
    }

    /// Poseidon of the one pool message (pool, zero address, payload length, payload), which the
    /// core binds to the facts; as wallet-core's `strk20_support::scripted_facts`.
    private static let messageCommitment = "0x4462a92c3096d0e33c571f8ddf57ddd407bd61f0d3280c554797c7f05b58863"

    /// The prover's answer to a `starknet_proveTransaction` request: one pool message to the
    /// zero address, a placeholder proof, and facts bound to that message at the request's block.
    private static func proved(request body: Data) throws -> Data {
        let request = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        let block = ((request["params"] as? [String: Any])?["block_id"] as? [String: Any])?["block_number"] as? Int ?? 0
        let message: [String: Any] = ["from_address": pool, "payload": ["0x5ca1ab1e", "0x0"], "to_address": "0x0"]
        let facts = [
            "0x50524f4f4632", "0x5649525455414c5f534e4f53", "0x1", "0x5649525455414c5f534e4f5330",
            String(format: "0x%lx", block), "0x1", "0x1", "0x1", messageCommitment
        ]
        let result: [String: Any] = [
            "l2_to_l1_messages": [message],
            "proof": "cHJvb2Y=",
            "proof_facts": facts
        ]
        let reply: [String: Any] = ["jsonrpc": "2.0", "id": request["id"] ?? 0, "result": result]
        return try JSONSerialization.data(withJSONObject: reply)
    }
}
#endif
