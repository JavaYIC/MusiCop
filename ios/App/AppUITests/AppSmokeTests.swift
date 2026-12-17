import XCTest

final class AppSmokeTests: XCTestCase {
    @MainActor
    func testLanguageAndOfflinePlayback() {
        let app = XCUIApplication()
        app.launch()
        defer {
            let attachment = XCTAttachment(screenshot: app.screenshot())
            attachment.name = "MusiCop simulator"
            attachment.lifetime = .keepAlways
            add(attachment)
            if (testRun?.failureCount ?? 0) > 0 {
                let hierarchy = XCTAttachment(string: app.debugDescription)
                hierarchy.name = "Accessibility hierarchy"
                add(hierarchy)
            }
        }

        guard check(app.webViews.firstMatch.waitForExistence(timeout: 30), "The native player WebView did not launch.") else { return }
        let original = demoTrack(app, english: nil)
        guard check(original.waitForExistence(timeout: 60), "The bundled track was not accessible.") else { return }
        let wasEnglish = original.label.hasPrefix("Play")

        let settings = button(app, labels: [wasEnglish ? "Settings" : "设置"])
        let initialClose = button(app, labels: [wasEnglish ? "Close" : "关闭"])
        guard tap(settings, "The settings button is missing.") else { return }
        if !initialClose.waitForExistence(timeout: 5) && settings.isHittable {
            settings.tap()
        }
        guard check(initialClose.waitForExistence(timeout: 10), "The settings dialog did not open.") else { return }

        let language = wasEnglish ? "简体中文" : "English"
        // WebKit exposes buttons with aria-pressed as switches on iOS.
        guard tap(app.switches[language].firstMatch, "The language selector is missing.") else { return }
        let close = wasEnglish ? "关闭" : "Close"
        let localizedClose = button(app, labels: [close])
        guard tap(localizedClose, "The settings dialog did not switch languages.") else { return }
        guard check(localizedClose.waitForNonExistence(timeout: 15), "The settings dialog did not close.") else { return }
        let localizedSettings = button(app, labels: [wasEnglish ? "设置" : "Settings"])
        guard check(localizedSettings.waitForExistence(timeout: 15), "The application toolbar did not switch languages.") else { return }

        let localizedTrack = demoTrack(app, english: !wasEnglish)
        guard tap(localizedTrack, "The library did not switch languages or the localized track was not selectable.") else { return }
        let pause = button(app, labels: ["Pause", "暂停"])
        guard check(pause.waitForExistence(timeout: 12), "The track did not enter playback.") else { return }
        let progress = app.sliders.matching(NSPredicate(format: "label IN %@", argumentArray: [["Playback position", "播放进度"]])).firstMatch
        guard check(progress.waitForExistence(timeout: 8), "The playback timeline is missing.") else { return }
        guard let position = progress.value else {
            XCTFail("The playback timeline did not report its position.")
            return
        }
        let advanced = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value != %@", argumentArray: [position]), object: progress)
        guard check(XCTWaiter.wait(for: [advanced], timeout: 8) == .completed, "The offline audio clock did not advance.") else { return }
        guard tap(pause, "The pause control is missing during playback.") else { return }
        guard check(button(app, labels: ["Play", "播放"]).waitForExistence(timeout: 8), "The track did not pause.") else { return }

        guard tap(button(app, labels: ["Open Now Playing", "打开播放页"]), "Now Playing could not open.") else { return }
        let lyric = button(app, labels: ["信箱里藏着一束光"])
        XCTAssertTrue(lyric.waitForExistence(timeout: 10), "The bundled lyric did not render.")
    }

    // The accessible name now includes the visible track duration. Match the
    // playback action, title and artist independently of localized punctuation.
    @MainActor
    private func demoTrack(_ root: XCUIElement, english: Bool?) -> XCUIElement {
        let actions = english.map { [$0 ? "Play" : "播放"] } ?? ["Play", "播放"]
        let matches = actions.map { action in
            NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@ AND label CONTAINS %@",
                        argumentArray: [action, "晨间来信", "MusiCop"])
        }
        return root.buttons.matching(NSCompoundPredicate(orPredicateWithSubpredicates: matches)).firstMatch
    }

    @MainActor
    private func button(_ root: XCUIElement, labels: [String]) -> XCUIElement {
        root.buttons.matching(NSPredicate(format: "label IN %@", argumentArray: [labels])).firstMatch
    }

    @MainActor
    private func tap(_ element: XCUIElement, _ message: String) -> Bool {
        guard check(element.waitForExistence(timeout: 15), message) else { return false }
        element.tap()
        return true
    }

    private func check(_ condition: Bool, _ message: String) -> Bool {
        XCTAssertTrue(condition, message)
        return condition
    }
}
