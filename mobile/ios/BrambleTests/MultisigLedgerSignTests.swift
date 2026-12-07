@testable import Bramble
import BrambleCore
import Foundation
import XCTest

/// A Ledger co-signer signs a multisig intent on its device (`sign_multisig_intent_on_device`)
/// through the real core and `LedgerSigner`, over a device replaying the Speculos transcripts
/// (`extension-ledger.jsonl`) for the version, key and path. A Ledger-only wallet holds LedgerW
/// account 0, a 1-of-2 multisig it signs for, and an intent proposed against the fake node. No
/// transcript signs this intent's hash, so the device answers it with the recorded transfer
/// signature and the core refuses it before storing anything: that check, the sheet showing the
/// intent's own hash and signer, and cancel are the point here. A verified device signature is
/// covered in wallet-core; the hardware pass is the product owner's.
@MainActor
final class MultisigLedgerSignTests: XCTestCase {
    private static let key0 = "0x23156521d2acf1de4e36ff383f1281437cace4bf231a547a7f9f4aff7cc409d"
    /// A second signer, from the multisig fixture.
    private static let other = "0x426212993d56613e1886a4cbc5b58810570023581c2aab0b423277776b79d2e"
    private static let transferHashRequest =
        "5a02010020051899a4f58db1d9dd67bd2887ce37adfcbdd41c1163b49c345143e20184cdcd"
    private let ledger = LedgerDevice(id: UUID(), name: "Nano X 1A2B")

    private struct Rig {
        let core: WalletCore
        let node: MultisigNode
        let network: NetworkInfo
        let record: AccountRecord
        let intent: MultisigIntent
        let signer: LedgerSigner
        let device: TypedDataLedger
    }

    func testTheSheetShowsTheIntentsHashAndTheCoreChecksTheSignature() async throws {
        let rig = try await rig()
        var shown: (LedgerSigner.Stage, AccountRecord?)?
        rig.device.onHash = { shown = (rig.signer.stage, rig.signer.account) }
        let signing = try await start(rig)
        let run = Task { try await MultisigDeviceDriver.run(signing, device: rig.signer, account: rig.record) }
        try await until { rig.signer.stage == .scanning }
        rig.signer.choose(ledger)
        do {
            _ = try await run.value
            XCTFail("a signature over another hash is refused")
        } catch {
            XCTAssertNotNil(error as? CoreError)
        }
        rig.signer.finish()
        guard case let .confirming(hash) = shown?.0 else {
            XCTFail("the sheet showed the hash while the device asked")
            return
        }
        XCTAssertEqual(digits(hash), digits(rig.intent.transactionHash), "the intent's own hash, never another")
        XCTAssertEqual(shown?.1?.id, rig.record.id)
        XCTAssertEqual(rig.device.hashes.count, 1)
        XCTAssertEqual(try rig.core.multisigIntents(multisigId: rig.intent.multisigId).first?.signedPublicKeys, [])
        XCTAssertEqual(rig.signer.stage, .idle)
    }

    func testCancellingOnTheSheetSignsNothing() async throws {
        let rig = try await rig { $0.hold = true }
        let signing = try await start(rig)
        let run = Task { try await MultisigDeviceDriver.run(signing, device: rig.signer, account: rig.record) }
        try await until { rig.signer.stage == .scanning }
        rig.signer.choose(ledger)
        try await until { if case .confirming = rig.signer.stage { true } else { false } }
        rig.signer.cancel()
        let signed = try await run.value
        XCTAssertFalse(signed)
        XCTAssertTrue(rig.device.closed)
        XCTAssertEqual(try rig.core.multisigIntents(multisigId: rig.intent.multisigId).first?.signedPublicKeys, [])
    }

    func testARefusalOnTheDeviceParksAndTryAgainAsksForTheSameHash() async throws {
        let rig = try await rig { $0.refuseFirst = true }
        let signing = try await start(rig)
        let run = Task { try await MultisigDeviceDriver.run(signing, device: rig.signer, account: rig.record) }
        try await until { rig.signer.stage == .scanning }
        rig.signer.choose(ledger)
        try await until { if case .refused = rig.signer.stage { true } else { false } }
        rig.signer.retry()
        _ = try? await run.value
        rig.signer.finish()
        XCTAssertEqual(rig.device.hashes.count, 2)
        XCTAssertEqual(rig.device.hashes.first, rig.device.hashes.last, "the same hash, asked again")
    }

    func testOnlyAMemberLedgerRecordSignsOnItsDevice() async throws {
        let rig = try await rig()
        let read = try await intentRead(rig)
        XCTAssertThrowsError(try rig.core.signMultisigIntentOnDevice(
            intentId: rig.intent.id, signerAccountId: "missing", state: read
        ))
    }

    // MARK: Fixtures

    private func digits(_ felt: String) -> String {
        String(felt.lowercased().dropFirst(2).drop { $0 == "0" })
    }

    private func intentRead(_ rig: Rig) async throws -> MultisigStateRead {
        let core = rig.core, id = rig.intent.id
        return try await ChainReads.multisig(on: rig.network, via: rig.node) {
            try core.multisigIntentRead(intentId: id, nowMs: MultisigWallet.nowMs)
        } status: { read in read.status() }
    }

    private func start(_ rig: Rig) async throws -> MultisigDeviceSigning {
        try rig.core.signMultisigIntentOnDevice(
            intentId: rig.intent.id,
            signerAccountId: rig.record.id,
            state: try await intentRead(rig)
        )
    }

    private func rig(
        _ configure: (TypedDataLedger) -> Void = { _ in /* Answers every request. */ }
    ) async throws -> Rig {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let core = try WalletCore(dataDir: dir.path, clock: DeviceClock())
        let candidate = try XCTUnwrap(ledgerAccountCandidates(
            network: .sepolia,
            family: .openZeppelin,
            keys: [LedgerKey(scheme: .bramble, accountIndex: 0, publicKeyX: Self.key0)]
        ).first)
        let record = try core.createLedgerWallet(password: testPassword, request: candidate.request, activity: [])
        let multisig = try core.saveMultisigSetup(
            network: .sepolia,
            name: nil,
            config: ArgentMultisigConfig(threshold: 1, signerPublicKeys: [Self.key0, Self.other]),
            salt: "0x6272616d626c65",
            deployerAccountId: record.id
        )
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "extension-multisig-transactions", withExtension: "json")
        )
        let fixture = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let networks: [[String: Any]] = try fixtureValue(fixture, "networks")
        let net = try XCTUnwrap(networks.first { $0["networkId"] as? String == "SN_SEPOLIA" })
        let account: [String: Any] = try fixtureValue(net, "account")
        let node = try MultisigNode(
            account: [
                "classHash": try fixtureValue(account, "classHash") as String,
                "currentConfig": ["threshold": 1, "signerPublicKeys": multisig.signerPublicKeys]
            ],
            proposal: try fixtureValue(net, "proposal")
        )
        let network = try sepolia()
        let tracked = TokenPreferences(persisted: nil).tracked(network: .sepolia)
        let token = try XCTUnwrap(tracked.first { $0.token.symbol == "STRK" })
        let read = try await ChainReads.authority(of: multisig.address, on: network, via: node)
        let plan = try core.proposeMultisigTransaction(
            read: read,
            request: .transfer(tokenId: token.token.id, recipient: Self.other, amount: "1"),
            tokens: TokenPreferences(persisted: nil),
            confirmResend: false
        )
        let step = try await MultisigTxDriver.run(plan, network: network, transport: node)
        guard case .proposed(let id) = step else { throw MultisigTxError(step) }
        let intent = try XCTUnwrap(try core.multisigIntents(multisigId: multisig.id).first { $0.id == id })
        let script = try recordedLedgerExchanges(bundle: Bundle(for: Self.self))
        let replay = ReplayLedgerDevice(script: script)
        let signature = try XCTUnwrap(script[try hexBytes(Self.transferHashRequest)])
        let device = TypedDataLedger(replay: replay, signature: signature)
        configure(device)
        let signer = LedgerSigner(
            scanner: FakeLedgerScanner(bluetooth: .ready, devices: [ledger]),
            osGate: LedgerOsCheck.skipped
        ) { _ in device }
        return Rig(
            core: core,
            node: node,
            network: network,
            record: record,
            intent: intent,
            signer: signer,
            device: device
        )
    }
}
