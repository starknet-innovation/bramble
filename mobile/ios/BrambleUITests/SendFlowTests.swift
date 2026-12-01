import XCTest

/// Walks the Send journey on a simulator against design-mobile's offline fixture transport
/// (`-uiTestOfflineFixtures <state>`, answering from `RpcFixtures.generated.swift`, which carries
/// the node replies recorded from the extension's own send path), so nothing touches a network:
/// recipient validation, amount gates and Max, the review (facts, Cost box, risks, copy button,
/// Back to the details), the fee-failure and poisoning blocks, and Settings' deploy row with its
/// fee quoted on open. Only the opt-in submission fixture accepts an invoke, entirely in memory.
final class SendFlowTests: XCTestCase {
    private let recipient = "0x03fa78c2861131190760b151f3ee110f473940eca3fec8cc423ecc307b5241a3"
    private let lookalike = "0x2083610000000000000000000000000000000000000000000000000000098d9"

    override func setUpWithError() throws {
        continueAfterFailure = false
        try UITest.refuseRealPhrase()
    }

    override func tearDownWithError() throws {
        // Restores the XCTest default that setUp changed; nothing else is shared between tests.
        continueAfterFailure = true
        try super.tearDownWithError()
    }

    private func snapshot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func tap(_ element: XCUIElement) {
        UITest.tap(element)
    }

    private func type(_ text: String, into field: XCUIElement) {
        UITest.type(text, into: field)
    }

    /// Launches offline on Sepolia in the fixture `state`, importing the published phrase on a
    /// fresh install or unlocking the wallet an earlier test left.
    private func launch(_ state: String) -> XCUIApplication {
        let app = UITest.launch(fixtures: state)
        UITest.openWallet(app)
        return app
    }

    private func openSendDetails(_ app: XCUIApplication, to address: String) {
        tap(app.buttons["Send"])
        XCTAssertTrue(app.staticTexts["Send to"].waitForExistence(timeout: 5))
        type(address, into: app.textFields["Recipient address or saved name"])
        tap(app.buttons["Continue with address"])
        XCTAssertTrue(app.textFields["Amount to send"].waitForExistence(timeout: 5))
    }

    private func assertWrites(_ expected: Int, in app: XCUIApplication) {
        let marker = app.staticTexts["rpc-fixture-writes"]
        XCTAssertTrue(marker.waitForExistence(timeout: 5))
        XCTAssertEqual(marker.label, "rpc-fixture-writes-\(expected)")
    }

    private func assertNoWrites(_ app: XCUIApplication) {
        assertWrites(0, in: app)
    }

    private func assertReadyReview(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["Estimated fee: 0.008053 STRK"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["1.5 STRK"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["Network: Sepolia"].firstMatch.exists)
        XCTAssertTrue(app.buttons["Copy recipient address"].exists)
        XCTAssertTrue(app.buttons["Confirm and send"].isEnabled)
    }

    private func revealRecipient(_ app: XCUIApplication) {
        let reveal = app.buttons["Show full recipient address"]
        scrollTo(reveal, in: app)
        tap(reveal)
        XCTAssertTrue(revealedAddress(in: app).waitForExistence(timeout: 5))
    }

    private func revealedAddress(in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[recipient].firstMatch
    }

    private func prepareReview(_ app: XCUIApplication) {
        openSendDetails(app, to: recipient)
        type("1.5", into: app.textFields["Amount to send"])
        let doneTyping = app.buttons["Done"].firstMatch
        if doneTyping.waitForExistence(timeout: 3) { tap(doneTyping) }
        let review = app.buttons["Review send"]
        scrollTo(review, in: app)
        tap(review)
        assertReadyReview(app)
    }

    private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        let scroll = app.scrollViews.firstMatch
        for _ in 0..<3 {
            if element.isHittable { return }
            if element.frame.minY < scroll.frame.minY {
                scroll.swipeDown()
            } else {
                scroll.swipeUp()
            }
        }
        XCTAssertTrue(element.isHittable, "Could not reach \(element)")
    }

    func testAccessibleHomeAndSendReview() {
        let initialApp = launch("ready")
        initialApp.terminate()
        let app = UITest.launch(theme: "light", extra: [
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"
        ])
        UITest.openWallet(app)
        let send = app.buttons["Send"]
        let swap = app.buttons["Swap"]
        let receive = app.buttons["Receive"]
        XCTAssertTrue(send.isHittable && swap.isHittable && receive.isHittable)
        XCTAssertEqual(send.frame.minY, swap.frame.minY, accuracy: 1)
        XCTAssertGreaterThan(receive.frame.minY, send.frame.maxY)
        XCTAssertGreaterThanOrEqual(send.frame.height, 44)
        snapshot(app, "home-large-type")

        prepareReview(app)
        revealRecipient(app)
        let confirm = app.buttons["Confirm and send"]
        scrollTo(confirm, in: app)
        XCTAssertEqual(app.buttons.matching(identifier: "Confirm and send").count, 1)
        snapshot(app, "send-review-large-type")
        assertNoWrites(app)
    }

    func testBackgroundingReviewLocksAndDropsDraft() {
        let app = launch("ready")
        prepareReview(app)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.staticTexts["Welcome back"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Confirm and send"].exists)
        UITest.unlock(app)
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Confirm and send"].exists)
        tap(app.buttons["Send"])
        XCTAssertTrue(app.staticTexts["Send to"].waitForExistence(timeout: 5))
        assertNoWrites(app)
    }

    func testConfirmedSendWritesOnce() {
        // For the Duo check, begin closed. Open and close at Review, then open while Sending.
        let checkPoses = ProcessInfo.processInfo.environment["BRAMBLE_TEST_DUO_POSES"] == "1"
        var args = ["-uiTestSimulateSend"]
        if checkPoses { args.append("-uiTestWaitForDuoPose") }
        let app = UITest.launch(extra: args)
        UITest.openWallet(app)
        prepareReview(app)
        assertNoWrites(app)
        let window = app.windows.firstMatch
        let closedWidth = window.frame.width
        if checkPoses {
            XCTContext.runActivity(named: "Open the Duo at Review") { _ in
                waitForWidth(window) { $0 > closedWidth }
                assertReadyReview(app)
                revealRecipient(app)
                assertNoWrites(app)
            }
            XCTContext.runActivity(named: "Close the Duo at Review") { _ in
                waitForWidth(window) { $0 == closedWidth }
                assertReadyReview(app)
                XCTAssertTrue(revealedAddress(in: app).exists)
                assertNoWrites(app)
            }
        }

        let confirm = app.buttons["Confirm and send"]
        scrollTo(confirm, in: app)
        tap(confirm)
        if checkPoses {
            XCTAssertTrue(app.staticTexts["Sending your transaction…"].waitForExistence(timeout: 10))
            XCTContext.runActivity(named: "Open the Duo during submission") { _ in
                waitForWidth(window, timeout: 70) { $0 > closedWidth }
                XCTAssertTrue(app.staticTexts["Sending your transaction…"].exists)
            }
        }
        XCTAssertTrue(app.staticTexts["Send complete"].waitForExistence(timeout: checkPoses ? 95 : 15))
        XCTAssertTrue(app.buttons["View in Activity tab"].exists)
        assertWrites(1, in: app)
    }

    private func waitForWidth(
        _ window: XCUIElement,
        timeout: TimeInterval = 120,
        where matches: @escaping (CGFloat) -> Bool
    ) {
        let resized = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in matches(window.frame.width) },
            object: nil
        )
        XCTAssertEqual(XCTWaiter.wait(for: [resized], timeout: timeout), .completed)
    }

    func testDeployedSendUpToReview() {
        let app = launch("ready")
        tap(app.buttons["Send"])
        XCTAssertTrue(app.staticTexts["Send to"].waitForExistence(timeout: 5))
        snapshot(app, "send-recipient")
        type("0x12345not-hex", into: app.textFields["Recipient address or saved name"])
        tap(app.buttons["Continue with address"])
        XCTAssertTrue(app.staticTexts["Enter a valid Starknet address."].waitForExistence(timeout: 5))
        let field = app.textFields["Recipient address or saved name"]
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20) + recipient)
        tap(app.buttons["Continue with address"])

        let amount = app.textFields["Amount to send"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        type("0", into: amount)
        tap(app.buttons["Review send"])
        XCTAssertTrue(app.staticTexts["Enter an amount greater than zero."].waitForExistence(timeout: 5))
        tap(app.buttons["Max"])
        XCTAssertEqual(amount.value as? String, "125.5")
        snapshot(app, "send-details")
        tap(app.buttons["Review send"])

        XCTAssertTrue(app.staticTexts["Estimated fee: 0.008053 STRK"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["125.5 STRK"].exists)
        XCTAssertTrue(app.buttons["Copy recipient address"].exists)
        XCTAssertFalse(app.staticTexts["Risk and recovery"].exists, "nothing to warn about, so no panel")
        let confirm = app.buttons["Confirm and send"]
        XCTAssertTrue(confirm.exists && confirm.isEnabled)
        snapshot(app, "send-review")
        // No Edit button on the confirm face: Back returns to the details and drops the review.
        tap(app.buttons["Back"].firstMatch)
        XCTAssertTrue(app.textFields["Amount to send"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Confirm and send"].exists, "an edit drops the review")
        assertNoWrites(app)
    }

    func testUndeployedReviewShowsOneCombinedFee() {
        let app = launch("undeployed")
        openSendDetails(app, to: recipient)
        type("1.5", into: app.textFields["Amount to send"])
        tap(app.buttons["Review send"])
        // One figure for both transactions, with the deployment's share named under it.
        let total = NSPredicate(format: "label BEGINSWITH %@", "Estimated fee: ")
        XCTAssertTrue(app.staticTexts.matching(total).firstMatch.waitForExistence(timeout: 15))
        let share = NSPredicate(format: "label BEGINSWITH %@", "Creating this account on Starknet is ")
        XCTAssertTrue(app.staticTexts.matching(share).firstMatch.exists)
        XCTAssertTrue(app.staticTexts["Risk and recovery"].exists)
        XCTAssertTrue(app.buttons["Confirm and send"].isEnabled)
        snapshot(app, "send-review-undeployed")
        assertNoWrites(app)
    }

    func testSettingsDeployRowQuotesTheFeeOnOpen() {
        let app = launch("undeployed")
        XCTAssertFalse(app.buttons["Deploy account"].exists, "Home no longer flags an undeployed account")
        tap(app.buttons["Settings"])
        tap(app.buttons["Deploy account"])
        let quote = NSPredicate(format: "label BEGINSWITH %@", "Maximum network fee: ")
        XCTAssertTrue(app.staticTexts.matching(quote).firstMatch.waitForExistence(timeout: 15))
        // Asserted, never tapped: quoting is a read, so the fixture node sees no write.
        XCTAssertTrue(app.buttons["Deploy"].isEnabled)
        snapshot(app, "deploy-account")
    }

    func testFeeFailureAndPoisoningBlockConfirm() {
        let app = launch("feeFailure")
        openSendDetails(app, to: recipient)
        type("1", into: app.textFields["Amount to send"])
        tap(app.buttons["Review send"])
        let feeFailure = app.staticTexts[
            "Couldn't estimate the network fee right now. Check your connection and retry before sending."
        ]
        XCTAssertTrue(feeFailure.waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["Retry fee estimate"].exists)
        XCTAssertTrue(app.staticTexts["Fee estimate unavailable. Retry before authorizing this transaction."].exists)
        XCTAssertFalse(app.buttons["Confirm and send"].isEnabled)
        snapshot(app, "send-review-fee-failure")
        tap(app.buttons["Back"])
        tap(app.buttons["Back"])
        let field = app.textFields["Recipient address or saved name"]
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 70) + lookalike)
        tap(app.buttons["Continue with address"])
        type("1", into: app.textFields["Amount to send"])
        tap(app.buttons["Review send"])
        let poisoned = app.staticTexts["This recipient closely mimics a saved address. Change it and review again."]
        XCTAssertTrue(poisoned.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["Confirm and send"].isEnabled)
        snapshot(app, "send-review-poisoned")
        assertNoWrites(app)
    }
}
