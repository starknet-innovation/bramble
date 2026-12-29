@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// The reads a plan offers ahead (`TransferPlan.readAhead`) are posted beside its step, to the
/// endpoint that proved the chain and to no other. Twin of Android's `SendReadAheadTest`.
final class SendReadAheadTests: XCTestCase {
    /// Holds reads until `overlap` of them wait, so a driver that posts them in turn never finishes.
    private actor Gate {
        private let overlap: Int
        private var waiting: [CheckedContinuation<Void, Never>] = []

        init(overlap: Int) { self.overlap = overlap }

        func arrive() async {
            if waiting.count + 1 >= overlap {
                waiting.forEach { $0.resume() }
                waiting = []
                return
            }
            await withCheckedContinuation { waiting.append($0) }
        }
    }

    /// Answers the chain id everywhere but at `wrongChain`, and any other read, once the gate lets
    /// it through, with its endpoint's URL.
    private struct Node: RpcTransport {
        let gate: Gate
        var wrongChain: URL?

        func post(_ body: String, to url: URL, write _: Bool) async throws -> String {
            if body.contains("starknet_chainId") {
                let chain = url == wrongChain ? "0x534e5f4d41494e" : "0x534e5f5345504f4c4941"
                return #"{"jsonrpc":"2.0","id":1,"result":"\#(chain)"}"#
            }
            await gate.arrive()
            if body.contains("fails") { throw RpcTransportFailure.unreachable }
            return url.absoluteString
        }
    }

    private func request(_ id: UInt64, _ body: String = "read") -> RpcRequest {
        RpcRequest(id: id, body: body, maxResponseBytes: 1_024)
    }

    private func rpcId(_ reply: StepReply) -> UInt64? {
        guard case let .rpc(id, _, _, _, _) = reply else { return nil }
        return id
    }

    func testOnlyTheEndpointThatProvedTheChainAnswersAReadAhead() async throws {
        let urls = try sepolia().rpcUrls.compactMap(URL.init(string:))
        let node = Node(gate: Gate(overlap: 1), wrongChain: urls[0])
        let endpoint = RpcEndpoint(network: try sepolia(), transport: node)
        let chain = rpcChainIdRequest(id: 1)
        let (reply, reads) = await endpoint.read(id: 1, body: chain, purpose: .chainId, ahead: [request(2)])
        XCTAssertEqual(rpcId(reply), 1, "the chain was not proved")
        XCTAssertEqual(reads, [RpcResponse(id: 2, body: urls[1].absoluteString)])
        let bound = await endpoint.endpoint
        XCTAssertEqual(bound, urls[1])
    }

    func testReadsOverlapAndAFailedOneIsLeftOut() async throws {
        // Four posts must be in flight at once, or none is ever answered.
        let node = Node(gate: Gate(overlap: 4))
        let endpoint = RpcEndpoint(network: try sepolia(), transport: node)
        _ = await endpoint.exchange(id: 1, body: rpcChainIdRequest(id: 1), purpose: .chainId, write: false)
        let ahead = [request(3), request(4, "fails"), request(5)]
        let (reply, reads) = await endpoint.read(id: 2, body: "step", purpose: .nonce, ahead: ahead)
        XCTAssertEqual(rpcId(reply), 2, "the step's own read failed")
        XCTAssertEqual(Set(reads.map(\.id)), [3, 5])
    }
}
