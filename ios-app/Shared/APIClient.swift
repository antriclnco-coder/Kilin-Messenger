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

    /// Сетевая ошибка с понятной причиной: раньше любой сбой превращался
    /// в одно «Нет соединения», и нельзя было понять, что не так.
    static func networkFailure(_ error: Error) -> APIError {
        guard let urlError = error as? URLError else { return .network }
        let reason: String
        switch urlError.code {
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff:
            reason = "на телефоне нет интернета"
        case .cannotFindHost, .dnsLookupFailed:
            reason = "адрес не найден — проверьте, как он написан"
        case .cannotConnectToHost, .networkConnectionLost:
            reason = "сервер не отвечает — возможно, адрес недоступен из вашей сети, попробуйте другую сеть или VPN"
        case .timedOut:
            reason = "сервер не ответил вовремя — возможно, адрес недоступен из вашей сети, попробуйте другую сеть или VPN"
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
             .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot, .clientCertificateRejected:
            reason = "не удалось установить защищённое соединение (HTTPS)"
        case .appTransportSecurityRequiresSecureConnection:
            reason = "адрес должен начинаться с https://"
        case .badURL, .unsupportedURL:
            reason = "неверный адрес сервера"
        default:
            reason = "ошибка \(urlError.code.rawValue)"
        }
        return APIError(kind: .network, message: "Нет соединения с сервером: \(reason)")
    }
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
            throw APIError.networkFailure(error)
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
            throw APIError.networkFailure(error)
        }
    }

    private struct ServerError: Decodable { var error: String }

    /// Адрес из поля ввода → `https://хост[:порт]`: без пути, лишних слэшей
    /// и пробелов. Путь (`/chat`) ломал бы все запросы: к нему
    /// дописывается `/api/...`.
    static func normalizeServerAddress(_ input: String) -> URL? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.lowercased().hasPrefix("http://"), !text.lowercased().hasPrefix("https://") {
            text = "https://" + text
        }
        guard var components = URLComponents(string: text),
              let host = components.host?.lowercased(), !host.isEmpty, host.contains(".") || host == "localhost"
        else { return nil }
        components.scheme = components.scheme?.lowercased()
        components.host = host
        components.path = ""
        components.query = nil
        components.fragment = nil
        components.user = nil
        components.password = nil
        return components.url
    }

    /// Проверка адреса до сохранения: отвечает ли по нему сервер Kilin.
    /// Возвращает текст ошибки или `nil`, если всё в порядке. Отдельная
    /// сессия без токена — ответ 401 здесь не должен разлогинивать.
    static func probeServer(_ base: URL) async -> String? {
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.path = "/api/auth/username/available"
        components?.queryItems = [URLQueryItem(name: "u", value: "kilin_check")]
        guard let url = components?.url else { return "Неверный адрес сервера" }

        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        let session = URLSession(configuration: configuration)
        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            return APIError.networkFailure(error).message
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let body = String(decoding: data.prefix(4000), as: UTF8.self).lowercased()
        if (status == 401 || status == 403) && body.contains("vercel") {
            return "Сайт закрыт защитой Vercel. Отключите её: Vercel → проект → Settings → Deployment Protection → Vercel Authentication → Disabled"
        }
        if status == 404 {
            return "По этому адресу нет сервера Kilin (ответ 404). Проверьте адрес — нужен тот же, по которому открывается веб-версия"
        }
        guard (200..<300).contains(status) else {
            return "Сервер ответил ошибкой \(status)"
        }
        struct Availability: Decodable { var available: Bool? }
        guard (try? JSONDecoder().decode(Availability.self, from: data)) != nil, body.contains("available") else {
            return "По этому адресу открывается сайт, но не сервер Kilin"
        }
        return nil
    }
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

    /// Шаг «Как вас зовут»: логин, имя, фамилия и номер (nil — без номера).
    func setIdentity(username: String, firstName: String, lastName: String, phone: String?) async throws {
        try await send("POST", "/api/auth/username", body: [
            "username": username,
            "firstName": firstName,
            "lastName": lastName,
            "phone": phone ?? NSNull(),
        ])
    }

    // Профиль
    func myProfile() async throws -> MyProfile {
        try await send("GET", "/api/profile", as: ProfileResponse.self).profile
    }

    /// Не переданные поля остаются прежними. phone: .some(nil) — убрать номер.
    func updateProfile(
        firstName: String? = nil,
        lastName: String? = nil,
        phone: String?? = nil,
        bio: String? = nil,
        style: AvatarStyle? = nil
    ) async throws {
        var body: [String: Any] = [:]
        if let firstName { body["firstName"] = firstName }
        if let lastName { body["lastName"] = lastName }
        if let phone { body["phone"] = phone ?? NSNull() }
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

    // Контакты
    func contacts() async throws -> [Contact] {
        try await send("GET", "/api/contacts", as: ContactsResponse.self).contacts
    }

    func addContact(username: String) async throws -> Contact {
        try await send("POST", "/api/contacts", body: ["username": username], as: ContactResponse.self).contact
    }

    func addContact(phone: String) async throws -> Contact {
        try await send("POST", "/api/contacts", body: ["phone": phone], as: ContactResponse.self).contact
    }

    func removeContact(username: String) async throws {
        try await send("DELETE", "/api/contacts", body: ["username": username])
    }

    // Чаты
    func chats() async throws -> ChatsResponse {
        try await send("GET", "/api/chats", as: ChatsResponse.self)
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

    /// clientId не даёт серверу создать дубль при повторе; sendAt в будущем —
    /// сообщение становится отложенным.
    func sendMessage(
        _ chatId: String,
        text: String,
        replyTo: String?,
        attachment: OutgoingAttachment?,
        clientId: String? = nil,
        sendAt: Date? = nil,
        albumId: String? = nil
    ) async throws -> SendResponse {
        var body: [String: Any] = ["text": text]
        if let replyTo { body["replyTo"] = replyTo }
        if let clientId { body["clientId"] = clientId }
        if let albumId { body["albumId"] = albumId }
        if let sendAt { body["sendAt"] = (sendAt.timeIntervalSince1970 * 1000).rounded() }
        if let attachment {
            body["attachment"] = ["kind": attachment.kind.rawValue, "dataUrl": attachment.dataURL, "name": attachment.name]
        }
        return try await send("POST", "/api/chats/\(Self.segment(chatId))/messages", body: body, as: SendResponse.self)
    }

    func setPinned(_ chatId: String, _ messageId: String, pinned: Bool) async throws {
        try await send("POST", messagePath(chatId, messageId, "pin"), body: ["pinned": pinned])
    }

    func saveTranscript(_ chatId: String, _ messageId: String, text: String) async throws {
        try await send("POST", messagePath(chatId, messageId, "transcript"), body: ["text": text])
    }

    func search(_ chatId: String, query: String) async throws -> [SearchHit] {
        try await send(
            "GET", "/api/chats/\(Self.segment(chatId))/search",
            query: [URLQueryItem(name: "q", value: query)], as: SearchResponse.self
        ).results
    }

    func sendScheduledNow(_ chatId: String, _ scheduledId: String) async throws {
        try await send("POST", "/api/chats/\(Self.segment(chatId))/scheduled/\(Self.segment(scheduledId))", body: ["action": "sendNow"])
    }

    func cancelScheduled(_ chatId: String, _ scheduledId: String) async throws {
        try await send("DELETE", "/api/chats/\(Self.segment(chatId))/scheduled/\(Self.segment(scheduledId))")
    }

    func saveFolders(_ folders: [ChatFolder]) async throws -> [ChatFolder] {
        let body: [[String: Any]] = folders.map {
            ["id": $0.id, "name": $0.name, "emoji": $0.emoji ?? NSNull(), "chatIds": $0.chatIds]
        }
        return try await send("PUT", "/api/folders", body: ["folders": body], as: FoldersResponse.self).folders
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
