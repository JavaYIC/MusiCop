import Capacitor
import Foundation
import Security

final class MusiCopBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(MusiCopCredentialsPlugin())
    }
}

@objc(MusiCopCredentialsPlugin)
final class MusiCopCredentialsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "MusiCopCredentialsPlugin"
    let jsName = "MusiCopCredentials"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise)
    ]

    private let accountPaths: Set<String> = [
        "/api/nuser/account/get", "/api/user/playlist", "/api/playlist/detail",
        "/api/v6/playlist/detail", "/api/song/detail/", "/api/song/enhance/player/url"
    ]
    private let publicPaths: Set<String> = [
        "/api/login/qrcode/unikey", "/api/login/qrcode/client/login",
        "/api/cloudsearch/pc", "/api/song/lyric"
    ]
    private let maxResponseBytes = 3 * 1024 * 1024
    private let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "io.github.javayic.musicop.netease",
        kSecAttrAccount as String: "netease"
    ]

    private func readCookie() -> String? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let cookie = call.getString("cookie"), cookie.hasPrefix("MUSIC_U="),
              cookie.utf8.count > "MUSIC_U=".utf8.count, cookie.utf8.count <= 8192,
              !cookie.contains("\r"), !cookie.contains("\n") else {
            call.reject("登录会话格式无效。")
            return
        }

        let attributes: [String: Any] = [
            kSecValueData as String: Data(cookie.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(item as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let insert = item.merging(attributes) { _, value in value }
            status = SecItemAdd(insert as CFDictionary, nil)
            if status == errSecDuplicateItem {
                status = SecItemUpdate(item as CFDictionary, attributes as CFDictionary)
            }
        }
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("无法保存登录会话。")
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        let status = SecItemDelete(item as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            call.resolve()
        } else {
            call.reject("无法清除登录会话。")
        }
    }

    @objc func request(_ call: CAPPluginCall) {
        let authenticated = call.getBool("authenticated") ?? false
        guard let address = call.getString("url"), address.utf8.count <= 8192,
              let parts = URLComponents(string: address),
              parts.scheme == "https", parts.host == "music.163.com",
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
              let url = parts.url else {
            call.reject("请求地址无效。")
            return
        }
        let path = parts.percentEncodedPath
        guard accountPaths.contains(path) || (!authenticated && publicPaths.contains(path)) else {
            call.reject("此接口不支持该请求。")
            return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if authenticated, let cookie = readCookie() {
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
        }

        Task {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.httpShouldSetCookies = false
            configuration.httpCookieStorage = nil
            configuration.urlCache = nil
            configuration.timeoutIntervalForRequest = 15
            configuration.timeoutIntervalForResource = 25
            let session = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
            defer { session.invalidateAndCancel() }
            do {
                let (bytes, rawResponse) = try await session.bytes(for: request)
                guard let response = rawResponse as? HTTPURLResponse,
                      response.expectedContentLength <= Int64(maxResponseBytes) else {
                    call.reject("服务器响应无效。")
                    return
                }
                var data = Data()
                for try await byte in bytes {
                    guard data.count < maxResponseBytes else {
                        call.reject("服务器响应过大。")
                        return
                    }
                    data.append(byte)
                }
                let body = (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed))
                    ?? String(decoding: data, as: UTF8.self)
                var result: [String: Any] = ["status": response.statusCode, "data": body]
                if path == "/api/login/qrcode/client/login",
                   response.statusCode == 200, (body as? [String: Any])?["code"] as? Int == 803,
                   let cookie = confirmedCookie(from: response, url: url) {
                    result["cookie"] = cookie
                }
                call.resolve(result)
            } catch {
                call.reject("暂时无法连接网易云。")
            }
        }
    }

    private func confirmedCookie(from response: HTTPURLResponse, url: URL) -> String? {
        let fields = response.allHeaderFields.reduce(into: [String: String]()) { headers, field in
            if let name = field.key as? String, let value = field.value as? String {
                headers[name] = value
            }
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: fields, for: url)
        guard let session = cookies.first(where: { $0.name == "MUSIC_U" && !$0.value.isEmpty }) else {
            return nil
        }
        var header = "MUSIC_U=\(session.value)"
        if let csrf = cookies.first(where: { $0.name == "__csrf" && !$0.value.isEmpty }) {
            header += "; __csrf=\(csrf.value)"
        }
        guard header.utf8.count <= 8192, !header.contains("\r"), !header.contains("\n") else { return nil }
        return header
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
