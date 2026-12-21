@testable import Bramble
import BrambleCore
import XCTest

/// One wallet holding the multisig fixture phrase's OpenZeppelin signers 0 to 3 and the fixture
/// multisig (`extension-multisig-transactions.json`, Sepolia), over a `MultisigNode` answering from
/// the extension's recorded proposal. Shared by the multisig transaction suites.
struct MultisigWallet {
    /// The wall clock the reads report (any fixed time).
    static let nowMs: UInt64 = 1_790_000_000_000
    /// The fixture phrase's OpenZeppelin accounts this wallet restores.
    private static let signerIndexes: ClosedRange<UInt32> = 0...3
    /// STRK's base units per token.
    private static let unit: UInt64 = 1_000_000_000_000_000_000

    let net: [String: Any]
    let core: WalletCore
    let node: MultisigNode
    let network: NetworkInfo
    /// The wallet's data directory, for a test that damages a file in it.
    let directory: URL

    var account: [String: Any] { (net["account"] as? [String: Any]) ?? [:] }
    var proposal: [String: Any] { (net["proposal"] as? [String: Any]) ?? [:] }
    var multisigId: String { account["id"] as? String ?? "" }
    var address: String { account["address"] as? String ?? "" }

    /// A fresh wallet in a temporary directory, from the fixture in `bundle`.
    static func make(bundle: Bundle) throws -> Self {
        let url = try XCTUnwrap(bundle.url(forResource: "extension-multisig-transactions", withExtension: "json"))
        let fixture = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let networks: [[String: Any]] = try fixtureValue(fixture, "networks")
        let sepoliaNet = try XCTUnwrap(networks.first { $0["networkId"] as? String == "SN_SEPOLIA" })
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let walletCore = try WalletCore(dataDir: dir.path, clock: DeviceClock())
        try walletCore.importWallet(password: testPassword, phrase: try fixtureValue(fixture, "mnemonic"))
        _ = try walletCore.restoreRecoveredAccounts(network: .sepolia, selections: signerIndexes.map { index in
            RecoverySelection(family: .openZeppelin, accountIndex: index, classHash: nil)
        })
        let fakeNode = try MultisigNode(
            account: try fixtureValue(sepoliaNet, "account"),
            proposal: try fixtureValue(sepoliaNet, "proposal")
        )
        let wallet = Self(net: sepoliaNet, core: walletCore, node: fakeNode, network: try sepolia(), directory: dir)
        let deploy: [String: Any] = try fixtureValue(sepoliaNet, "deploy")
        let input: [String: Any] = try fixtureValue(deploy, "input")
        let keys: [String] = try fixtureValue(input, "signerPublicKeys")
        _ = try walletCore.saveMultisigSetup(
            network: .sepolia,
            name: nil,
            config: ArgentMultisigConfig(threshold: try fixtureValue(input, "threshold"), signerPublicKeys: keys),
            salt: try fixtureValue(input, "salt"),
            deployerAccountId: try wallet.signer(try fixtureValue(deploy, "deployerAccountIndex"))
        )
        return wallet
    }

    /// The vault record of the fixture signer at OpenZeppelin index `index`.
    func signer(_ index: Int) throws -> String {
        let key = try signerKey(index)
        return try XCTUnwrap(try core.accountRecords(network: .sepolia).first { $0.publicKey == key }).id
    }

    /// The public key of the fixture signer at OpenZeppelin index `index`.
    func signerKey(_ index: Int) throws -> String {
        let signers: [[String: Any]] = try fixtureValue(net, "signers")
        return try XCTUnwrap(signers.first { $0["accountIndex"] as? Int == index }?["publicKey"] as? String)
    }

    func stored() throws -> [MultisigIntent] { try core.multisigIntents(multisigId: multisigId) }

    /// The fixture's one STRK transfer, as the composer sends it: token id, recipient, decimal text.
    func transfer() throws -> MultisigProposalRequest {
        let calls: [[String: Any]] = try fixtureValue(proposal, "calls")
        let call = try XCTUnwrap(calls.first)
        let calldata: [String] = try fixtureValue(call, "calldata")
        let contract: String = try fixtureValue(call, "contractAddress")
        // `transfer(recipient, amount.low, amount.high)`.
        let (recipient, amountLow) = (try XCTUnwrap(calldata.first), try XCTUnwrap(calldata.dropFirst().first))
        let low = try XCTUnwrap(UInt64(amountLow.dropFirst("0x".count), radix: MultisigNode.hexRadix))
        let base = Self.unit
        let fraction = String(String(format: "%018llu", low % base).reversed().drop { $0 == "0" }.reversed())
        let tracked = TokenPreferences(persisted: nil).tracked(network: .sepolia)
        let token = try XCTUnwrap(tracked.first { feltDigits($0.token.address) == feltDigits(contract) })
        let amount = fraction.isEmpty ? "\(low / base)" : "\(low / base).\(fraction)"
        return .transfer(tokenId: token.token.id, recipient: recipient, amount: amount)
    }

    /// Proposes `request` (the fixture transfer by default) through the app's driver.
    func propose(
        _ request: MultisigProposalRequest? = nil,
        confirmResend: Bool = false
    ) async throws -> MultisigTxStep {
        let read = try await ChainReads.authority(of: address, on: network, via: node)
        let plan = try core.proposeMultisigTransaction(
            read: read,
            request: try request ?? transfer(),
            tokens: TokenPreferences(persisted: nil),
            confirmResend: confirmResend
        )
        return try await MultisigTxDriver.run(plan, network: network, transport: node)
    }

    /// The read a sign, submit or import of `id` takes, through the app's endpoint loop.
    func intentRead(_ id: String) async throws -> MultisigStateRead {
        let walletCore = core
        return try await ChainReads.multisig(on: network, via: node) {
            try walletCore.multisigIntentRead(intentId: id, nowMs: Self.nowMs)
        } status: { read in read.status() }
    }
}

/// A felt's hex digits without the prefix or leading zeros, for comparing spellings.
func feltDigits(_ felt: String) -> String {
    String(felt.lowercased().dropFirst("0x".count).drop { $0 == "0" })
}
