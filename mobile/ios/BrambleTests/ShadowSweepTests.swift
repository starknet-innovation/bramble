@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// Settings › Shadow accounts' Check balances and Sweep, over a real core and the extension's
/// recorded node (`extension-strk20-shadow-ops.jsonl`), twin of Android's `ShadowSweepTest`: the
/// read's windows and balances replayed request for request, the listed accounts as the extension
/// lists them, the sweep to its review in the extension's words, and its refusals.
@MainActor
final class ShadowSweepTests: XCTestCase {
    private let origin = "https://example.com"
    private let label = "Market"
    private let pageId = "0f8fad5b-d9cb-469f-a165-70867728950e"

    private struct NoNetwork: PortfolioTransport {
        func perform(_: HttpRequest) -> HttpOutcome {
            HttpOutcome(status: 0, retryAfter: nil, body: nil, timedOut: false)
        }
    }

    /// The published wallet's Mainnet account with the fixture's scope recorded at nonce 1, by
    /// approving the site's commitment request over the offline privacy fixture.
    private func recordedCore() async throws -> (WalletCore, String) {
        let core = try unlockedCore()
        let account = try mainnetAccountId(core)
        try core.selectAccount(accountId: account)
        let fixture = FixturePrivacyTransport(scenario: "registered")
        let off = privacyCapabilities()
        let sink = DappRequestSink(core: core, rpc: fixture, http: NoNetwork(), privacy: fixture) { off }
        _ = sink.answer(
            DappRequest(origin: origin, id: pageId, method: "wallet_requestAccounts", params: nil), shown: .mainnet
        )
        _ = sink.approve(try XCTUnwrap(sink.cards.first), accountId: account)
        let commitment = DappRequest(
            origin: origin,
            id: pageId,
            method: "wallet_strk20ShadowAccountCommitment",
            params: #"{"dapp_name":"Market","nonce":"0x1"}"#
        )
        _ = sink.answer(commitment, shown: .mainnet)
        sink.strk20.approve(try XCTUnwrap(sink.cards.first)) { _ in /* The page's answer is not under test. */ }
        await sink.strk20.idle()
        guard case let .listed(scopes) = ShadowAccounts.read(core, accountId: account) else {
            throw XCTSkip("the commitment did not record its scope")
        }
        XCTAssertEqual(scopes.map(\.nonces), [["0x1"]])
        return (core, account)
    }

    private func read(_ core: WalletCore, _ account: String, node: ShadowNode) async throws -> ShadowBalances.Outcome {
        let endpoint = RpcEndpoint(network: try mainnet(), transport: node)
        return await ShadowBalances.run({
            try core.prepareStrk20ShadowBalances(
                accountId: account, origin: origin, label: label, preferences: TokenPreferences(persisted: nil)
            )
        }, endpoint: endpoint)
    }

    // MARK: Check balances

    func testTheReadListsWhatTheExtensionListed() async throws {
        let (core, account) = try await recordedCore()
        for id in ["recorded-plus-scan-empty", "undeployed-holding-tracked-tokens"] {
            let shadow = try ShadowCase.named(id)
            let node = ShadowNode(shadow)
            guard case let .listed(balances) = try await read(core, account, node: node) else {
                XCTFail("\(id): the read failed")
                return
            }
            XCTAssertGreaterThanOrEqual(node.answered, shadow.rpc.count, "\(id): every recorded request was sent")
            XCTAssertEqual(balances.accounts.map(\.nonce), shadow.accounts.map { $0["nonce"] as? String }, id)
            XCTAssertEqual(balances.accounts.map(\.address), shadow.accounts.map { $0["address"] as? String }, id)
            XCTAssertEqual(balances.accounts.map(\.deployed), shadow.accounts.map { $0["deployed"] as? Bool }, id)
            XCTAssertEqual(balances.accounts.map(\.recorded), shadow.accounts.map { $0["recorded"] as? Bool }, id)
            let held = shadow.accounts.map { account in
                (account["balances"] as? [[String: Any]] ?? []).map { "\($0["formatted"] ?? "") \($0["symbol"] ?? "")" }
            }
            // Same holdings; the core lists them in the token catalog's order (ETH before STRK).
            let listed = balances.accounts.map { $0.balances.map { "\($0.formatted) \($0.symbol)" }.sorted() }
            XCTAssertEqual(listed, held.map { $0.sorted() }, id)
            XCTAssertEqual(balances.unlisted, [], id)
        }
    }

    func testTheListReadsAsTheExtensionShowsIt() {
        let empty = Strk20ShadowAccountEntry(
            nonce: "0x1", address: "0x5ad00001", deployed: true, recorded: true, balances: []
        )
        XCTAssertEqual(ShadowBalances.label(empty.nonce), "#1")
        XCTAssertEqual(ShadowBalances.holdings(empty), "No tracked tokens")
        let held = Strk20ShadowAccountEntry(
            nonce: "0xa", address: "0x5ad0000a", deployed: false, recorded: false, balances: [
                Strk20ShadowAccountBalance(tokenId: "s", symbol: "STRK", balance: "0x1", formatted: "1.5"),
                Strk20ShadowAccountBalance(tokenId: "e", symbol: "ETH", balance: "0x1", formatted: "0.1")
            ]
        )
        XCTAssertEqual(ShadowBalances.label(held.nonce), "#10")
        XCTAssertEqual(ShadowBalances.holdings(held), "1.5 STRK, 0.1 ETH")
        let unlisted = Strk20ShadowBalances(accounts: [], unlisted: ["0xffffffffffffffff", "0x10000000000000000"])
        XCTAssertEqual(
            ShadowBalances.unlisted(unlisted),
            "Not listable through the anonymizer: #18446744073709551615, #18446744073709551616"
        )
        XCTAssertNil(ShadowBalances.unlisted(Strk20ShadowBalances(accounts: [], unlisted: [])))
    }

    func testAScopeNotRecordedIsRefusedBeforeAnyRead() async throws {
        let core = try unlockedCore()
        let account = try mainnetAccountId(core)
        let node = ShadowNode(try ShadowCase.named("scope-not-recorded"))
        let outcome = try await read(core, account, node: node)
        XCTAssertEqual(outcome, .failed("shadow account scope not recorded"))
        XCTAssertEqual(node.answered, 0)
        XCTAssertEqual(
            FriendlyError.message("shadow account scope not recorded"),
            "Bramble has no record of this shadow account. Nothing was sent."
        )
    }

    // MARK: Sweep

    func testTheReviewIsTheExtensionsSentences() throws {
        let tokens = try mainnet().tokens
        let eth = try XCTUnwrap(tokens.first { $0.symbol == "ETH" })
        for (id, held) in [("one-token", ["STRK"]), ("several-tokens-scan-window-nonce", ["STRK", "ETH"])] {
            let shadow = try ShadowCase.named(id)
            let nonce = (shadow.json["message"] as? [String: Any])?["nonce"] as? String ?? ""
            let review = Strk20ShadowSweepReview(
                accountId: "a",
                origin: origin,
                label: label,
                nonce: Strk20Activation.decimal(hex: nonce) ?? nonce,
                anonymizer: "0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7",
                tokens: held,
                fee: Strk20InvokeFee(recipient: "0x1", token: eth.address, amount: "1", expiresAtMs: 0)
            )
            XCTAssertEqual(Strk20Sweep.lines(review, tokens: tokens), shadow.summaries, id)
        }
        let unknown = Strk20InvokeFee(recipient: "0x1", token: "0x7e57", amount: "5", expiresAtMs: 0)
        XCTAssertEqual(Strk20Sweep.fee(unknown, tokens: tokens), "5 (0x7e57)")
    }

    private func sweep(
        _ core: WalletCore, _ account: String, nonce: String, node: ShadowNode
    ) throws -> Strk20Sweep {
        let fixture = FixturePrivacyTransport(scenario: "registered")
        let network = try mainnet()
        let endpoint = RpcEndpoint(network: network, transport: node)
        let driver = Strk20ProofDriver(endpoint: endpoint, network: .mainnet, privacy: fixture, http: fixture)
        let open = { [origin, label] in
            try core.prepareStrk20ShadowSweep(
                accountId: account,
                origin: origin,
                label: label,
                nonce: nonce,
                preferences: TokenPreferences(persisted: nil)
            )
        }
        return Strk20Sweep(driver: driver, tokens: network.tokens, open: open) { /* Never confirmed here. */ }
    }

    /// The fixture's one-token sweep, run to its review: the shadow read from the recorded node,
    /// the private balance, pool fee and relay quote from the offline privacy fixture.
    private func reviewedSweep() async throws -> Strk20Sweep {
        let (core, account) = try await recordedCore()
        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let fixture = FixturePrivacyTransport(scenario: "registered")
        let node = ShadowNode(try ShadowCase.named("one-token"), fallback: fixture)
        let model = try sweep(core, account, nonce: "0x1", node: node)
        await model.begin().value
        return model
    }

    func testASweepReachesItsReviewOverTheRecordedNode() async throws {
        let model = try await reviewedSweep()
        guard case let .review(lines) = model.stage else {
            XCTFail("no review: \(model.stage)")
            return
        }
        XCTAssertEqual(lines.first, "Sweep your shadow account #1 for \(origin)")
        XCTAssertEqual(lines[2], "Settles STRK back into private notes")
        XCTAssertTrue(lines[3].hasPrefix("Private relay fee "), lines[3])
        model.close()
    }

    func testSweepRefusalsAreTheExtensionsLines() async throws {
        let (core, account) = try await recordedCore()
        // Off by default: the core refuses before any read.
        let node = ShadowNode(try ShadowCase.named("untracked-only"))
        let gated = try sweep(core, account, nonce: "0x1", node: node)
        await gated.begin().value
        XCTAssertEqual(gated.stage, .failure(FriendlyError.message("unsupported STRK20 action"), unknown: false))
        XCTAssertEqual(node.answered, 0)

        try core.debugSetPrivacyCapabilities(capabilities: PrivacyWrites.all)
        let untracked = try sweep(core, account, nonce: "0x1", node: node)
        await untracked.begin().value
        XCTAssertEqual(untracked.stage, .failure(
            "This shadow account holds none of your tracked tokens. Nothing was sent.", unknown: false
        ))
        let outside = try sweep(core, account, nonce: "0x10", node: ShadowNode(try ShadowCase.named("one-token")))
        await outside.begin().value
        XCTAssertEqual(outside.stage, .failure(
            "Bramble has no record of this shadow account. Nothing was sent.", unknown: false
        ))
    }
}
