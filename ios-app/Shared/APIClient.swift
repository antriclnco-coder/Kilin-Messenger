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

    static let network = APIError(kind: .network, message: L("Нет соединения с сервером"))

    /// Сетевая ошибка с понятной причиной: раньше любой сбой превращался
    /// в одно «Нет соединения», и нельзя было понять, что не так.
    static func networkFailure(_ error: Error) -> APIError {
        guard let urlError = error as? URLError else { return .network }
        let reason: String
        switch urlError.code {
        case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff:
            reason = L("на телефоне нет интернета")
        case .cannotFindHost, .dnsLookupFailed:
            reason = L("адрес не найден — проверьте, как он написан")
        case .cannotConnectToHost, .networkConnectionLost:
            reason = L("сервер не отвечает — возможно, адрес недоступен из вашей сети, попробуйте другую сеть или VPN")
        case .timedOut:
            reason = L("сервер не ответил вовремя — возможно, адрес недоступен из вашей сети, попробуйте другую сеть или VPN")
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
             .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot, .clientCertificateRejected:
            reason = L("не удалось установить защищённое соединение (HTTPS)")
        case .appTransportSecurityRequiresSecureConnection:
            reason = L("адрес должен начинаться с https://")
        case .badURL, .unsupportedURL:
            reason = L("неверный адрес сервера")
        default:
            reason = L("ошибка %@", "\(urlError.code.rawValue)")
        }
        return APIError(kind: .network, message: L("Нет соединения с сервером: %@", "\(reason)"))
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
        // Для списка «Устройства» на сервере.
        request.setValue(DeviceInfo.model, forHTTPHeaderField: "X-Kilin-Device")
        request.setValue(DeviceInfo.system, forHTTPHeaderField: "X-Kilin-System")
        request.setValue(DeviceInfo.app, forHTTPHeaderField: "X-Kilin-App")
        // Часовой пояс — чтобы Kilin знал, который у человека час (id пояса — ASCII).
        request.setValue(TimeZone.current.identifier, forHTTPHeaderField: "X-Kilin-TimeZone")
        // Язык интерфейса: на нём сервер пишет системные сообщения, ошибки, BotFather и Kilin.
        request.setValue(Localization.serverLanguage, forHTTPHeaderField: "Accept-Language")
        return request
    }

    // MARK: Базовый запрос

    /// Запрос без полезного ответа (сервер отвечает `{ok: true}`).
    func send(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: Any]? = nil,
        headers: [String: String] = [:],
        timeout: TimeInterval? = nil
    ) async throws {
        _ = try await send(method, path, query: query, body: body, headers: headers, timeout: timeout, as: OKResponse.self)
    }

    func send<T: Decodable>(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: Any]? = nil,
        headers: [String: String] = [:],
        timeout: TimeInterval? = nil,
        as type: T.Type
    ) async throws -> T {
        var request = authorizedRequest(url(path, query: query), method: method)
        if let timeout { request.timeoutInterval = timeout }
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
            let message = (try? JSONDecoder().decode(ServerError.self, from: data)).map { Localization.server($0.error) }
            switch status {
            case 401:
                // Запрос с явным токеном (проверка второго аккаунта, выход)
                // не должен разлогинивать текущий аккаунт.
                if headers["Authorization"] == nil { onUnauthorized?() }
                throw APIError(kind: .unauthorized, message: message ?? L("Требуется вход"), status: status)
            case 404:
                throw APIError(kind: .notFound, message: message ?? L("Не найдено"), status: status)
            case 429:
                let retry = (response as? HTTPURLResponse)?
                    .value(forHTTPHeaderField: "Retry-After")
                    .flatMap(TimeInterval.init)
                throw APIError(kind: .rateLimited, message: message ?? L("Слишком много попыток"), status: status, retryAfter: retry)
            default:
                throw APIError(kind: .server, message: message ?? L("Ошибка сервера (%@)", "\(status)"), status: status)
            }
        }

        do {
            return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
        } catch {
            throw APIError(kind: .decoding, message: L("Сервер ответил в неожиданном формате"), status: status)
        }
    }

    /// Файл вложения с авторизацией.
    func download(_ relative: String) async throws -> (Data, String?) {
        guard let url = absoluteURL(relative) else { throw APIError(kind: .notFound, message: L("Файл не найден")) }
        do {
            let (data, response) = try await session.data(for: authorizedRequest(url))
            let http = response as? HTTPURLResponse
            guard let http, (200..<300).contains(http.statusCode) else {
                if http?.statusCode == 401 { onUnauthorized?() }
                throw APIError(kind: .notFound, message: L("Файл не найден"), status: http?.statusCode ?? 0)
            }
            return (data, http.value(forHTTPHeaderField: "Content-Type"))
        } catch let error as APIError {
            throw error
        } catch {
            throw APIError.networkFailure(error)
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
        // Токен передаём явно: к этому моменту он уже может быть стёрт из Keychain.
        try? await send("POST", "/api/auth/logout", headers: ["Authorization": "Bearer \(token)"])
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

    /// Профиль по явному токену — проверить сохранённый аккаунт перед переключением.
    func myProfile(token: String) async throws -> MyProfile {
        try await send("GET", "/api/profile", headers: ["Authorization": "Bearer \(token)"], as: ProfileResponse.self).profile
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

    /// Кто может добавлять в группы.
    func setGroupInvites(_ policy: GroupInvitePolicy) async throws {
        try await send("POST", "/api/profile", body: ["groupInvites": policy.rawValue])
    }

    /// Приватность: отправляются только переданные поля.
    func setPrivacy(lastSeen: PrivacyAudience? = nil, calls: PrivacyAudience? = nil, accountTtlMonths: Int? = nil) async throws {
        var privacy: [String: Any] = [:]
        if let lastSeen { privacy["lastSeen"] = lastSeen.rawValue }
        if let calls { privacy["calls"] = calls.rawValue }
        if let accountTtlMonths { privacy["accountTtlMonths"] = accountTtlMonths }
        try await send("POST", "/api/profile", body: ["privacy": privacy])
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
        // system=1 — показать «Системные уведомления», channels=1 — каналы
        // (старым сборкам сервер их не отдаёт: они не знают такие чаты).
        try await send(
            "GET", "/api/chats",
            query: [URLQueryItem(name: "system", value: "1"), URLQueryItem(name: "channels", value: "1")],
            as: ChatsResponse.self
        )
    }

    func createDM(username: String) async throws -> String {
        try await send("POST", "/api/chats", body: ["username": username], as: CreateChatResponse.self).chatId
    }

    func createGroup(title: String, members: [String]) async throws -> String {
        try await createGroupReporting(title: title, members: members).chatId
    }

    /// То же с объяснением, кого не удалось добавить (`notice`).
    func createGroupReporting(title: String, members: [String]) async throws -> CreateChatResponse {
        try await send("POST", "/api/chats", body: ["title": title, "members": members], as: CreateChatResponse.self)
    }

    /// Добавить участников; в ответе — кого пропустили (запретили приглашения).
    func addMembers(_ chatId: String, usernames: [String]) async throws -> AddMembersResponse {
        try await send(
            "POST", "/api/chats/\(Self.segment(chatId))",
            body: ["action": "addMembers", "usernames": usernames], as: AddMembersResponse.self
        )
    }

    /// Ссылка-приглашение группы (только админ); reset — заменить новой.
    func inviteLink(_ chatId: String, reset: Bool = false) async throws -> String {
        try await send(
            "POST", "/api/chats/\(Self.segment(chatId))",
            body: ["action": reset ? "resetInviteLink" : "inviteLink"], as: InviteLinkResponse.self
        ).code
    }

    func invitePreview(_ code: String) async throws -> InvitePreview {
        try await send("GET", "/api/invite/\(Self.segment(code))", as: InviteResponse.self).invite
    }

    /// Вступить в группу по ссылке. Возвращает id чата.
    func joinInvite(_ code: String) async throws -> String {
        try await send("POST", "/api/invite/\(Self.segment(code))", as: CreateChatResponse.self).chatId
    }

    /// Поиск сообщений сразу по всем чатам.
    // Каналы

    /// Создать канал; `username` — публичное имя (без него канал частный).
    func createChannel(title: String, description: String, username: String?, style: AvatarStyle = .empty) async throws -> String {
        var body: [String: Any] = ["kind": "channel", "title": title, "description": description]
        if let username, !username.isEmpty { body["username"] = username }
        if let avatar = style.avatar { body["avatar"] = avatar }
        if let emoji = style.emoji { body["emoji"] = emoji }
        if let color = style.color { body["color"] = color }
        if let gradient = style.gradient { body["gradient"] = gradient }
        return try await send("POST", "/api/chats", body: body, as: CreateChatResponse.self).chatId
    }

    /// Свободно ли имя канала (`chatId` — свой канал при смене имени).
    func channelUsernameAvailable(_ username: String, chatId: String? = nil) async throws -> UsernameAvailability {
        var query = [URLQueryItem(name: "username", value: username)]
        if let chatId { query.append(URLQueryItem(name: "chatId", value: chatId)) }
        return try await send("GET", "/api/channel-username", query: query, as: UsernameAvailability.self)
    }

    func searchChannels(_ query: String) async throws -> [ChannelCard] {
        try await send("GET", "/api/search/channels", query: [URLQueryItem(name: "q", value: query)], as: ChannelSearchResponse.self).channels
    }

    func channelCard(_ username: String) async throws -> ChannelCard {
        try await send("GET", "/api/channels/\(Self.segment(username))", as: ChannelResponse.self).channel
    }

    /// Последние посты публичного канала без подписки (только чтение).
    func channelPosts(_ username: String, limit: Int = 30) async throws -> ChannelPostsResponse {
        try await send(
            "GET", "/api/channels/\(Self.segment(username))/messages",
            query: [URLQueryItem(name: "limit", value: String(limit))], as: ChannelPostsResponse.self
        )
    }

    /// Подписаться на публичный канал. Возвращает id чата.
    func joinChannel(_ username: String) async throws -> String {
        try await send("POST", "/api/channels/\(Self.segment(username))", as: CreateChatResponse.self).chatId
    }

    /// Подписчики, админы или чёрный список канала — для админов, постранично.
    func channelPeople(_ chatId: String, filter: String, offset: Int = 0, limit: Int = 50) async throws -> ChannelPeopleResponse {
        try await send(
            "GET", "/api/chats/\(Self.segment(chatId))/members",
            query: [
                URLQueryItem(name: "filter", value: filter),
                URLQueryItem(name: "offset", value: String(offset)),
                URLQueryItem(name: "limit", value: String(limit)),
            ],
            as: ChannelPeopleResponse.self
        )
    }

    /// Отметить просмотры постов канала (каждый человек — один раз на пост).
    func markViewed(_ chatId: String, ids: [String]) async {
        try? await send("POST", "/api/chats/\(Self.segment(chatId))/views", body: ["ids": ids])
    }

    func searchAll(_ query: String) async throws -> [GlobalSearchHit] {
        try await send("GET", "/api/search", query: [URLQueryItem(name: "q", value: query)], as: GlobalSearchResponse.self).results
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

    /// «Записывает голосовое / видео»: kind — voice, video или stop (перестал).
    func sendActivity(_ chatId: String, kind: String) async {
        try? await send("POST", "/api/chats/\(Self.segment(chatId))/typing", body: ["kind": kind])
    }

    // Сообщения
    func messages(_ chatId: String, markRead: Bool, limit: Int) async throws -> MessagesResponse {
        // compact=1: без фото-аватарок в каждом сообщении (до 300 КБ × число сообщений на
        // каждое обновление ленты). Аватарки участников группы берёт `ChatStore` из списка
        // участников; старый сервер параметр игнорирует и шлёт как раньше.
        var query = [URLQueryItem(name: "limit", value: String(limit)), URLQueryItem(name: "compact", value: "1")]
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
            var payload: [String: Any] = ["kind": attachment.kind.rawValue, "dataUrl": attachment.dataURL, "name": attachment.name]
            if let width = attachment.width, let height = attachment.height {
                payload["width"] = width
                payload["height"] = height
            }
            if attachment.round { payload["round"] = true }
            body["attachment"] = payload
        }
        return try await send("POST", "/api/chats/\(Self.segment(chatId))/messages", body: body, as: SendResponse.self)
    }

    // Kilin (ИИ-ассистент). Поток ответа — `AssistantStream`.
    func assistantPath(_ chatId: String) -> String {
        "/api/chats/\(Self.segment(chatId))/assistant"
    }

    func stopAssistant(_ chatId: String) async throws {
        try await send("POST", assistantPath(chatId), body: ["action": "stop"])
    }

    func regenerateAssistant(_ chatId: String) async throws {
        try await send("POST", assistantPath(chatId), body: ["action": "regenerate"])
    }

    func clearAssistant(_ chatId: String) async throws {
        try await send("DELETE", assistantPath(chatId))
    }

    func assistantModels() async throws -> AssistantModelsResponse {
        try await send("GET", "/api/assistant/models", as: AssistantModelsResponse.self)
    }

    /// nil — вернуть модель по умолчанию.
    func setAssistantModel(_ model: String?) async throws {
        try await send("POST", "/api/assistant/models", body: ["model": model ?? NSNull()])
    }

    /// Тарифы Kilin Plus: каталог, текущий тариф и использование Kilin.
    func planOverview() async throws -> PlanOverview {
        try await send("GET", "/api/plan", as: PlanOverview.self)
    }

    /// «Сообщить, когда откроется покупка» — включить или выключить.
    func setPlanNotify(_ enabled: Bool) async throws {
        try await send("POST", "/api/plan", body: ["notify": enabled])
    }

    func setPinned(_ chatId: String, _ messageId: String, pinned: Bool) async throws {
        try await send("POST", messagePath(chatId, messageId, "pin"), body: ["pinned": pinned])
    }

    /// Кто прочитал своё сообщение в группе.
    func readers(_ chatId: String, _ messageId: String) async throws -> ReadersResponse {
        try await send("GET", messagePath(chatId, messageId, "readers"), as: ReadersResponse.self)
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

    /// Нажатие кнопки под сообщением бота. Сервер ждёт ответа бота до ~4 с
    /// (`answerCallbackQuery`) — отсюда запас во времени запроса; nil — бот промолчал.
    func pressButton(_ chatId: String, _ messageId: String, data: String) async throws -> ButtonAnswer? {
        try await send(
            "POST",
            messagePath(chatId, messageId, "callback"),
            body: ["data": data],
            timeout: 15,
            as: ButtonPressResponse.self
        ).answer
    }

    func forward(_ chatId: String, _ messageId: String, to target: String) async throws {
        try await send("POST", messagePath(chatId, messageId, "forward"), body: ["chatId": target])
    }

    // Звонки. Короткие таймауты: зависший на плохой сети запрос не должен
    // держать звонок — лучше быстро повторить (сервер ждёт опрос раз в секунду).
    static let callTimeout: TimeInterval = 8

    func iceConfig() async throws -> IceServersResponse {
        try await send("GET", "/api/calls/ice-servers", timeout: Self.callTimeout, as: IceServersResponse.self)
    }

    func pollCall(chatId: String?) async throws -> CallPoll {
        let query = chatId.map { [URLQueryItem(name: "chatId", value: $0)] } ?? []
        return try await send("GET", "/api/calls", query: query, timeout: Self.callTimeout, as: CallPoll.self)
    }

    func callSignal(_ body: [String: Any]) async throws {
        try await send("POST", "/api/calls", body: body, timeout: Self.callTimeout)
    }

    func callSignal<T: Decodable>(_ body: [String: Any], as type: T.Type) async throws -> T {
        try await send("POST", "/api/calls", body: body, timeout: Self.callTimeout, as: type)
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
    // Устройства (активные сеансы)
    func deviceSessions() async throws -> DeviceSessionsResponse {
        try await send("GET", "/api/auth/sessions", as: DeviceSessionsResponse.self)
    }

    func terminateSession(_ id: String) async throws {
        try await send("DELETE", "/api/auth/sessions/\(Self.segment(id))")
    }

    func terminateOtherSessions() async throws {
        try await send("DELETE", "/api/auth/sessions")
    }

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
    /// Размер фото/видео в пикселях — уходит на сервер вместе с файлом.
    var width: Int? = nil
    var height: Int? = nil
    /// Видеосообщение («кружок») — только у видео.
    var round = false
}
