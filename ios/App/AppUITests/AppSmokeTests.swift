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
        }

        let web = app.webViews.firstMatch
        guard check(web.waitForExistence(timeout: 25), "The native player WebView did not launch.") else { return }
        let headings = NSPredicate(format: "label IN %@", argumentArray: [["离线样曲", "Offline samples"]])
        let offlineHeading = web.staticTexts.matching(headings).firstMatch
        guard check(offlineHeading.waitForExistence(timeout: 20), "The local offline library did not load.") else { return }
        let original = button(web, labels: ["播放 晨间来信，MusiCop", "Play 晨间来信, MusiCop"])
        guard check(original.waitForExistence(timeout: 20), "The bundled tracks did not load.") else { return }
        let wasEnglish = offlineHeading.label == "Offline samples"

        guard tap(button(web, labels: ["Settings", "设置"]), "The settings button is missing.") else { return }
        let language = wasEnglish ? "简体中文" : "English"
        let languageText = web.staticTexts[language].firstMatch
        if languageText.waitForExistence(timeout: 5) && languageText.isHittable {
            languageText.tap()
        } else {
            guard tap(web.radioButtons[language].firstMatch, "The language selector is missing.") else { return }
        }
        let close = wasEnglish ? "关闭" : "Close"
        guard tap(button(web, labels: [close]), "The settings dialog did not switch languages.") else { return }
        let switchedHeading = web.staticTexts[wasEnglish ? "离线样曲" : "Offline samples"].firstMatch
        guard check(switchedHeading.waitForExistence(timeout: 10), "The library did not render in the selected language.") else { return }

        guard tap(original, "The bundled track was not selectable.") else { return }
        let pause = button(web, labels: ["Pause", "暂停"])
        guard check(pause.waitForExistence(timeout: 12), "The track did not enter playback.") else { return }
        let elapsed = web.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "0:0[1-9]")).firstMatch
        guard check(elapsed.waitForExistence(timeout: 12), "The offline audio clock did not advance.") else { return }

        guard tap(button(web, labels: ["Open Now Playing", "打开播放页"]), "Now Playing could not open.") else { return }
        let lyric = button(web, labels: ["信箱里藏着一束光"])
        guard check(lyric.waitForExistence(timeout: 10), "The bundled lyric did not render.") else { return }
        guard tap(pause, "The pause control is missing in Now Playing.") else { return }
        XCTAssertTrue(button(web, labels: ["Play", "播放"]).waitForExistence(timeout: 8), "The track did not pause.")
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
