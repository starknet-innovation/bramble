#if DEBUG
import BrambleCore
import Foundation

/// An opt-in Send-only fixture. Simulates an invoke and its status in memory using the hash
/// the core recorded before handing out the write. Every other request stays on the offline node.
struct FixtureSendTransport: RpcTransport {
    private let base: FixtureTransport
    private let core: WalletCore
    private let accountId: String
    private let responseDelay: Duration

    /// The longer delay gives Device Hub time to switch displays during the simulated submission.
    private static let poseDelaySeconds = 85

    init?(
        base: FixtureTransport,
        core: WalletCore,
        accountId: String,
        arguments: [String] = ProcessInfo.processInfo.arguments
    ) {
        guard arguments.contains("-uiTestSimulateSend") else { return nil }
        self.base = base
        self.core = core
        self.accountId = accountId
        responseDelay = arguments.contains("-uiTestWaitForDuoPose") ? .seconds(Self.poseDelaySeconds) : .zero
    }

    private struct Request: Decodable {
        let id: UInt64
        let method: String
    }

    private struct StatusRequest: Decodable {
        let params: Params

        struct Params: Decodable {
            let transactionHash: String
        }
    }

    func post(_ body: String, to url: URL, write: Bool) async throws -> String {
        let data = Data(body.utf8)
        let decoder = JSONDecoder()
        let request = try decoder.decode(Request.self, from: data)
        switch (request.method, write) {
        case ("starknet_addInvokeTransaction", true):
            FixtureTransport.writes.increment()
            guard let hash = try core.activity(accountId: accountId).first?.hash else {
                throw FixtureTransport.Failure.unknownRequest
            }
            try await Task.sleep(for: responseDelay)
            return try reply(id: request.id, result: ["transaction_hash": hash])

        case ("starknet_getTransactionStatus", false):
            decoder.keyDecodingStrategy = .convertFromSnakeCase
            let hash = try decoder.decode(StatusRequest.self, from: data).params.transactionHash
            guard try core.activity(accountId: accountId).contains(where: { $0.hash == hash }) else {
                throw FixtureTransport.Failure.unknownRequest
            }
            return try reply(id: request.id, result: [
                "finality_status": "ACCEPTED_ON_L2",
                "execution_status": "SUCCEEDED"
            ])

        default:
            return try base.post(body, to: url, write: write)
        }
    }

    private func reply(id: UInt64, result: [String: String]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id, "result": result])
        return String(decoding: data, as: UTF8.self)
    }
}
#endif
