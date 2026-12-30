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
        "/api/cloudsearch/pc", "/api/song/lyric", "/api/song/lyric/v1", "/api/toplist/detail",
        "/api/playlist/list", "/api/playlist/highquality/list", "/api/artist/top", "/api/v1/artist/list",
        "/api/djradio/hot", "/api/djradio/hot/v1", "/api/dj/program/byradio"
    ]
    private let maxResponseBytes = 3 * 1024 * 1024
    // A QR confirmation is not an authenticated profile yet. Keep its credential
    // native and short-lived until the matching account lookup succeeds.
    private let candidateLock = NSLock()
    private struct Candidate {
        let cookie: String
        let expires: Date
        var verified = false
    }
    private var candidates: [String: Candidate] = [:]

    private func stage(_ cookie: String) -> String {
        candidateLock.lock()
        defer { candidateLock.unlock() }
        let now = Date()
        candidates = candidates.filter { $0.value.expires > now }
        if candidates.count >= 4, let oldest = candidates.min(by: { $0.value.expires < $1.value.expires }) {
            candidates.removeValue(forKey: oldest.key)
        }
        let id = UUID().uuidString
        candidates[id] = Candidate(cookie: cookie, expires: now.addingTimeInterval(60))
        return id
    }

    private func candidate(_ id: String, consume: Bool = false) -> String? {
        candidateLock.lock()
        defer { candidateLock.unlock() }
        guard let entry = candidates[id], entry.expires > Date() else { return nil }
        if consume {
            guard entry.verified else { return nil }
            candidates.removeAll()
        }
        return entry.cookie
    }

    private func verifyCandidate(_ id: String, response: HTTPURLResponse, body: Any) {
        guard response.statusCode == 200,
              let payload = body as? [String: Any], payload["code"] as? Int == 200,
              let profile = payload["profile"] as? [String: Any],
              let userId = profile["userId"],
              let number = UInt64(String(describing: userId)), number > 0 else { return }
        candidateLock.lock()
        defer { candidateLock.unlock() }
        candidates[id]?.verified = true
    }

    private let item: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "io.github.javayic.musicop.netease",
        kSecAttrAccount as String: "netease"
    ]

    private func readCookie() throws -> String? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
              let cookie = String(data: data, encoding: .utf8), !cookie.isEmpty else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status == errSecSuccess ? errSecDecode : status))
        }
        return cookie
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let id = call.getString("candidateId"), let cookie = candidate(id, consume: true) else {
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
        candidateLock.lock()
        candidates.removeAll()
        candidateLock.unlock()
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
        let publicComments = path.range(of: "^/api/v1/resource/comments/R_SO_4_[0-9]{1,20}$",
                                        options: .regularExpression) != nil
        let publicArtist = path.range(of: "^/api/(v1/artist|v1/album|artist/albums)/[1-9][0-9]{0,19}$",
                                      options: .regularExpression) != nil
        // These are the only two new operations. Never accept a caller-supplied POST body or method.
        let query = parts.percentEncodedQuery ?? ""
        let readLikes = authenticated && path == "/api/song/like/get" &&
            query.range(of: "^uid=[1-9][0-9]{0,19}$", options: .regularExpression) != nil
        let writeLike = authenticated && path == "/api/radio/like" &&
            query.range(of: "^trackId=[1-9][0-9]{0,19}&like=(true|false)$", options: .regularExpression) != nil
        guard readLikes || writeLike || accountPaths.contains(path) ||
                (!authenticated && (publicPaths.contains(path) || publicComments || publicArtist)) else {
            call.reject("此接口不支持该请求。")
            return
        }

        var request = URLRequest(url: url)
        if writeLike {
            var endpoint = parts
            endpoint.query = nil
            request.url = endpoint.url
            request.httpMethod = "POST"
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data((query + "&alg=itembased&time=3").utf8)
        } else {
            request.httpMethod = "GET"
        }
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let candidateId = call.getString("candidateId")
        if let id = candidateId {
            guard authenticated, path == "/api/nuser/account/get", let cookie = candidate(id) else {
                call.reject("登录会话已失效。")
                return
            }
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
        } else if authenticated {
            do {
                guard let cookie = try readCookie() else {
                    // Guests need no network round-trip to discover that there is no session.
                    call.resolve(["status": 401, "data": ["code": 401]])
                    return
                }
                request.setValue(cookie, forHTTPHeaderField: "Cookie")
            } catch {
                call.reject("暂时无法读取登录会话。")
                return
            }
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
                if let id = candidateId { verifyCandidate(id, response: response, body: body) }
                var result: [String: Any] = ["status": response.statusCode, "data": body]
                if path == "/api/login/qrcode/client/login" {
                    let code = (body as? [String: Any])?["code"] as? Int ?? 0
                    result["data"] = ["code": code]
                    if response.statusCode == 200, code == 803,
                       let cookie = confirmedCookie(from: response, url: url) {
                        result["candidateId"] = stage(cookie)
                    }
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
