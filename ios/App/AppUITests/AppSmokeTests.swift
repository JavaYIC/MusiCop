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

        let web = app.webViews.firstMatch
        guard check(web.waitForExistence(timeout: 25), "The native player WebView did not launch.") else { return }
        let original = button(web, labels: ["播放 晨间来信，MusiCop", "Play 晨间来信, MusiCop"])
        guard check(original.waitForExistence(timeout: 20), "The bundled tracks did not load.") else { return }
        let wasEnglish = original.label == "Play 晨间来信, MusiCop"

        let settings = button(web, labels: [wasEnglish ? "Settings" : "设置"])
        let initialClose = button(web, labels: [wasEnglish ? "Close" : "关闭"])
        guard tap(settings, "The settings button is missing.") else { return }
        if !initialClose.waitForExistence(timeout: 5) && settings.isHittable {
            settings.tap()
        }
        guard check(initialClose.waitForExistence(timeout: 10), "The settings dialog did not open.") else { return }

        let language = wasEnglish ? "简体中文" : "English"
        // WebKit exposes buttons with aria-pressed as switches on iOS.
        guard tap(web.switches[language].firstMatch, "The language selector is missing.") else { return }
        let close = wasEnglish ? "关闭" : "Close"
        guard tap(button(web, labels: [close]), "The settings dialog did not switch languages.") else { return }
        let localizedSettings = button(web, labels: [wasEnglish ? "设置" : "Settings"])
        guard check(localizedSettings.waitForExistence(timeout: 10) && localizedSettings.isHittable,
                    "The application toolbar did not switch languages or the settings dialog remained open.") else { return }

        let localizedTrack = button(web, labels: [wasEnglish ? "播放 晨间来信，MusiCop" : "Play 晨间来信, MusiCop"])
        guard tap(localizedTrack, "The library did not switch languages or the localized track was not selectable.") else { return }
        let pause = button(web, labels: ["Pause", "暂停"])
        guard check(pause.waitForExistence(timeout: 12), "The track did not enter playback.") else { return }
        let progress = web.sliders.matching(NSPredicate(format: "label IN %@", argumentArray: [["Playback position", "播放进度"]])).firstMatch
        guard check(progress.waitForExistence(timeout: 8), "The playback timeline is missing.") else { return }
        guard let position = progress.value as? String else {
            XCTFail("The playback timeline did not report its position.")
            return
        }
        let advanced = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value != %@", position), object: progress)
        guard check(XCTWaiter.wait(for: [advanced], timeout: 8) == .completed, "The offline audio clock did not advance.") else { return }
        guard tap(pause, "The pause control is missing during playback.") else { return }
        guard check(button(web, labels: ["Play", "播放"]).waitForExistence(timeout: 8), "The track did not pause.") else { return }

        guard tap(button(web, labels: ["Open Now Playing", "打开播放页"]), "Now Playing could not open.") else { return }
        let lyric = button(web, labels: ["信箱里藏着一束光"])
        XCTAssertTrue(lyric.waitForExistence(timeout: 10), "The bundled lyric did not render.")
    }

    @MainActor
    private func button(_ web: XCUIElement, labels: [String]) -> XCUIElement {
        web.buttons.matching(NSPredicate(format: "label IN %@", argumentArray: [labels])).firstMatch
    }

    @MainActor
    private func tap(_ element: XCUIElement, _ message: String) -> Bool {
        guard check(element.waitForExistence(timeout: 10) && element.isHittable, message) else { return false }
        element.tap()
        return true
    }

    private func check(_ condition: Bool, _ message: String) -> Bool {
        XCTAssertTrue(condition, message)
        return condition
    }
}
