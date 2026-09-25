import Foundation

/// Ошибка запроса к серверу. `message` — готовый текст для пользователя.
struct APIError: LocalizedError, Equatable {
    enum Kind: Equatable {
        case unauthorized, rateLimited, notFound, server, network, decoding, notConfigured
    }

    var kind: Kind
    var message: String
    var status: Int = 0
    var retryAfter: TimeInterval? = nil

    var errorDescription: String? { message }

    static let network = APIError(kind: .network, message: "Нет соединения с сервером")
}

/// Клиент REST API Kilin. Авторизация — заголовок `Authorization: Bearer`.
final class APIClient: @unchecked Sendable {
    /// Вызывается, когда сервер ответил 401: сессия больше не действует.
    var onUnauthorized: (@Sendable () -> Void)?
    var tokenProvider: @Sendable () -> String? = { Keychain.sessionToken }

    let session: URLSession

    init() {
        let configuration = URLSessionConfiguration.default
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.timeoutIntervalForRequest = 30
        configuration.waitsForConnectivity = false
        configuration.urlCache = nil
        session = URLSession(configuration: configuration)
    }

    var baseURL: URL { AppConfig.serverURL }

    /// Сегмент пути: id чатов содержат двоеточия (`dm:a:b`), их кодируем.
    static func segment(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_.~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    func url(_ path: String, query: [URLQueryItem] = []) -> URL {
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        var components = URLComponents(string: base + path) ?? URLComponents()
        if !query.isEmpty { components.queryItems = query }
        return components.url ?? baseURL
    }

    /// Абсолютный адрес для относительного url из ответа (вложения).
    func absoluteURL(_ relative: String) -> URL? {
        if relative.hasPrefix("http") { return URL(string: relative) }
        var base = baseURL.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        return URL(string: base + relative)
    }

    func authorizedRequest(_ url: URL, method: String = "GET") -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let token = tokenProvider() {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    // MARK: Базовый запрос

    /// Запрос без полезного ответа (сервер отвечает `{ok: true}`).
    func send(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: Any]? = nil,
        headers: [String: String] = [:]
    ) async throws {
        _ = try await send(method, path, query: query, body: body, headers: headers, as: OKResponse.self)
    }

    func send<T: Decodable>(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: Any]? = nil,
        headers: [String: String] = [:],
        as type: T.Type
    ) async throws -> T {
        guard AppConfig.isServerConfigured else {
            throw APIError(kind: .notConfigured, message: "Укажите адрес сервера на экране входа")
        }
        var request = authorizedRequest(url(path, query: query), method: method)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError.network
        }

        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ServerError.self, from: data))?.error
            switch status {
            case 401:
                onUnauthorized?()
                throw APIError(kind: .unauthorized, message: message ?? "Требуется вход", status: status)
            case 404:
                throw APIError(kind: .notFound, message: message ?? "Не найдено", status: status)
            case 429:
                let retry = (response as? HTTPURLResponse)?
                    .value(forHTTPHeaderField: "Retry-After")
                    .flatMap(TimeInterval.init)
                throw APIError(kind: .rateLimited, message: message ?? "Слишком много попыток", status: status, retryAfter: retry)
            default:
                throw APIError(kind: .server, message: message ?? "Ошибка сервера (\(status))", status: status)
            }
        }

        do {
            return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
        } catch {
            throw APIError(kind: .decoding, message: "Сервер ответил в неожиданном формате", status: status)
        }
    }

    /// Файл вложения с авторизацией.
    func download(_ relative: String) async throws -> (Data, String?) {
        guard let url = absoluteURL(relative) else { throw APIError(kind: .notFound, message: "Файл не найден") }
        do {
            let (data, response) = try await session.data(for: authorizedRequest(url))
            let http = response as? HTTPURLResponse
            guard let http, (200..<300).contains(http.statusCode) else {
                if http?.statusCode == 401 { onUnauthorized?() }
                throw APIError(kind: .notFound, message: "Файл не найден", status: http?.statusCode ?? 0)
            }
            return (data, http.value(forHTTPHeaderField: "Content-Type"))
        } catch let error as APIError {
            throw error
        } catch {
            throw APIError.network
        }
    }

    private struct ServerError: Decodable { var error: String }
}

// MARK: - Эндпоинты

extension APIClient {
    // Вход
    func signIn(email: String, password: String) async throws -> AuthResponse {
        try await send("POST", "/api/auth/signin", body: ["email": email, "password": password], as: AuthResponse.self)
    }

    func signUp(email: String, password: String) async throws -> AuthResponse {
        try await send("POST", "/api/auth/signup", body: ["email": email, "password": password], as: AuthResponse.self)
    }

    func logout(token: String) async {
        // Старые версии сервера читали токен только из cookie — передаём и её.
        try? await send("POST", "/api/auth/logout", headers: ["Cookie": "kilin_session=\(token)"])
    }

    func usernameAvailable(_ username: String) async throws -> UsernameAvailability {
        try await send("GET", "/api/auth/username/available", query: [URLQueryItem(name: "u", value: username)], as: UsernameAvailability.self)
    }

    func setUsername(_ username: String) async throws {
        try await send("POST", "/api/auth/username", body: ["username": username])
    }

    // Профиль
    func myProfile() async throws -> MyProfile {
        try await send("GET", "/api/profile", as: ProfileResponse.self).profile
    }

    func updateProfile(bio: String? = nil, style: AvatarStyle? = nil) async throws {
        var body: [String: Any] = [:]
        if let bio { body["bio"] = bio }
        if let style {
            body["avatar"] = style.avatar ?? NSNull()
            body["emoji"] = style.emoji ?? NSNull()
            body["color"] = style.color ?? NSNull()
            body["gradient"] = style.gradient ?? NSNull()
        }
        try await send("POST", "/api/profile", body: body)
    }

    func profile(username: String) async throws -> PublicProfileResponse {
        try await send("GET", "/api/profile/\(Self.segment(username))", as: PublicProfileResponse.self)
    }

    func deleteAccount(password: String) async throws {
        try await send("DELETE", "/api/profile", body: ["password": password])
    }

    func searchUsers(_ query: String) async throws -> [UserSearchResult] {
        try await send("GET", "/api/users/search", query: [URLQueryItem(name: "q", value: query)], as: UsersResponse.self).users
    }

    // Чаты
    func chats() async throws -> [ChatSummary] {
        try await send("GET", "/api/chats", as: ChatsResponse.self).chats
    }

    func createDM(username: String) async throws -> String {
        try await send("POST", "/api/chats", body: ["username": username], as: CreateChatResponse.self).chatId
    }

    func createGroup(title: String, members: [String]) async throws -> String {
        try await send("POST", "/api/chats", body: ["title": title, "members": members], as: CreateChatResponse.self).chatId
    }

    func chatInfo(_ chatId: String) async throws -> ChatInfo {
        try await send("GET", "/api/chats/\(Self.segment(chatId))", as: ChatInfoResponse.self).chat
    }

    func chatAction(_ chatId: String, action: String, extra: [String: Any] = [:]) async throws {
        var body = extra
        body["action"] = action
        try await send("POST", "/api/chats/\(Self.segment(chatId))", body: body)
    }

    func sendTyping(_ chatId: String) async {
        try? await send("POST", "/api/chats/\(Self.segment(chatId))/typing")
    }

    // Сообщения
    func messages(_ chatId: String, markRead: Bool, limit: Int) async throws -> MessagesResponse {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if markRead { query.append(URLQueryItem(name: "read", value: "1")) }
        return try await send("GET", "/api/chats/\(Self.segment(chatId))/messages", query: query, as: MessagesResponse.self)
    }

    func sendMessage(_ chatId: String, text: String, replyTo: String?, attachment: OutgoingAttachment?) async throws -> String? {
        var body: [String: Any] = ["text": text]
        if let replyTo { body["replyTo"] = replyTo }
        if let attachment {
            body["attachment"] = ["kind": attachment.kind.rawValue, "dataUrl": attachment.dataURL, "name": attachment.name]
        }
        return try await send("POST", "/api/chats/\(Self.segment(chatId))/messages", body: body, as: SendResponse.self).id
    }

    private func messagePath(_ chatId: String, _ messageId: String, _ action: String) -> String {
        "/api/chats/\(Self.segment(chatId))/messages/\(Self.segment(messageId))/\(action)"
    }

    func editMessage(_ chatId: String, _ messageId: String, text: String) async throws {
        try await send("POST", messagePath(chatId, messageId, "edit"), body: ["text": text])
    }

    func deleteMessage(_ chatId: String, _ messageId: String) async throws {
        try await send("POST", messagePath(chatId, messageId, "delete"))
    }

    func toggleReaction(_ chatId: String, _ messageId: String, emoji: String) async throws {
        try await send("POST", messagePath(chatId, messageId, "reactions"), body: ["emoji": emoji])
    }

    func forward(_ chatId: String, _ messageId: String, to target: String) async throws {
        try await send("POST", messagePath(chatId, messageId, "forward"), body: ["chatId": target])
    }

    // Звонки
    func iceServers() async throws -> [IceServerDTO] {
        try await send("GET", "/api/calls/ice-servers", as: IceServersResponse.self).iceServers
    }

    func pollCall(chatId: String?) async throws -> CallPoll {
        let query = chatId.map { [URLQueryItem(name: "chatId", value: $0)] } ?? []
        return try await send("GET", "/api/calls", query: query, as: CallPoll.self)
    }

    func callSignal(_ body: [String: Any]) async throws {
        try await send("POST", "/api/calls", body: body)
    }

    func callSignal<T: Decodable>(_ body: [String: Any], as type: T.Type) async throws -> T {
        try await send("POST", "/api/calls", body: body, as: type)
    }

    // Push
    func registerPushToken(_ token: String, kind: String) async throws {
        try await send("POST", "/api/push/apns", body: [
            "token": token,
            "kind": kind,
            "environment": AppConfig.apnsEnvironment,
            "bundleId": AppConfig.bundleID,
        ])
    }

    func unregisterPushToken(_ token: String) async {
        try? await send("DELETE", "/api/push/apns", body: ["token": token])
    }

    // Модерация
    func blockedUsers() async throws -> [String] {
        try await send("GET", "/api/block", as: BlockedResponse.self).usernames
    }

    func setBlocked(_ username: String, blocked: Bool) async throws {
        try await send(blocked ? "POST" : "DELETE", "/api/block", body: ["username": username])
    }

    func report(chatId: String?, messageId: String?, username: String?, reason: String) async throws {
        var body: [String: Any] = ["reason": reason]
        if let chatId { body["chatId"] = chatId }
        if let messageId { body["messageId"] = messageId }
        if let username { body["username"] = username }
        try await send("POST", "/api/report", body: body)
    }
}

/// Вложение в формате сервера: data-URL внутри JSON.
struct OutgoingAttachment: Sendable {
    var kind: AttachmentKind
    var dataURL: String
    var name: String
    var localURL: URL?
}
