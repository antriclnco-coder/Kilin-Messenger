import SwiftUI
import Intents
import UserNotifications

/// Вкладки таб-бара: контакты, звонки, чаты и отдельный пузырёк
/// справа с аватаркой — свой профиль и настройки.
enum MainTab: Hashable {
    case contacts, calls, chats, profile
}

enum ChatRoute: Hashable {
    case chat(String)
    case profile(String)
    case groupInfo(String)
}

/// Состояние приложения: сессия, текущий пользователь, навигация, сервисы.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case launching, signedOut, needsUsername, signedIn
    }

    var phase: Phase = .launching
    var me: MyProfile?
    var blocked: Set<String> = []
    var selectedTab: MainTab = .chats
    var chatPath: [ChatRoute] = []
    var notice: String?
    /// Только что выбрал имя — показать шаг «Настройте профиль».
    var needsProfileSetup = false
    /// Экран входа в режиме регистрации (шаг 1 из 3 в индикаторе).
    var signUpMode = false

    let api: APIClient
    let chatList: ChatListStore
    let contacts: ContactsStore
    let calls: CallManager
    let push: PushManager
    /// Поток мгновенных обновлений с сервера.
    let realtime: RealtimeClient

    private(set) var isActive = true

    init() {
        let api = APIClient()
        self.api = api
        chatList = ChatListStore(api: api)
        contacts = ContactsStore(api: api)
        calls = CallManager(api: api)
        push = PushManager(api: api)
        realtime = RealtimeClient(api: api)
        me = LocalCache.load(MyProfile.self, from: "me")
        MediaStore.shared.api = api

        api.onUnauthorized = { [weak self] in
            Task { @MainActor in self?.handleUnauthorized() }
        }
        calls.nameResolver = { [weak self] chatId in
            guard let chat = self?.chatList.chat(chatId) else { return nil }
            return (chat.displayName, chat.style)
        }
        push.calls = calls
        push.onOpenChat = { [weak self] chatId in self?.openChat(chatId) }
    }

    var myUsername: String { me?.username ?? "" }

    // MARK: Сессия

    func bootstrap() async {
        Keychain.migrateToSharedGroupIfNeeded()
        guard Keychain.sessionToken != nil else {
            phase = .signedOut
            return
        }
        do {
            let profile = try await api.myProfile()
            applyProfile(profile)
        } catch let error as APIError where error.kind == .unauthorized {
            phase = .signedOut
        } catch {
            // Нет сети — открываемся из кэша, если он есть.
            if let me, !me.needsSetup {
                phase = .signedIn
                didSignIn()
            } else {
                phase = .signedOut
            }
        }
    }

    func signIn(email: String, password: String, createAccount: Bool) async throws {
        let response = createAccount
            ? try await api.signUp(email: email, password: password)
            : try await api.signIn(email: email, password: password)
        Keychain.sessionToken = response.session
        let profile = try await api.myProfile()
        applyProfile(profile)
    }

    func saveIdentity(username: String, firstName: String, lastName: String, phone: String?) async throws {
        try await api.setIdentity(username: username, firstName: firstName, lastName: lastName, phone: phone)
        let profile = try await api.myProfile()
        needsProfileSetup = true
        applyProfile(profile)
    }

    func finishProfileSetup() {
        needsProfileSetup = false
    }

    private func applyProfile(_ profile: MyProfile) {
        me = profile
        LocalCache.save(profile, as: "me")
        if profile.needsSetup {
            phase = .needsUsername
        } else {
            let wasSignedIn = phase == .signedIn
            phase = .signedIn
            if !wasSignedIn { didSignIn() }
        }
    }

    func reloadProfile() async {
        if let profile = try? await api.myProfile() {
            me = profile
            LocalCache.save(profile, as: "me")
        }
    }

    private func didSignIn() {
        realtime.start()
        chatList.start()
        calls.startWatching()
        Outbox.shared.attach(api: api)
        Task { await Outbox.shared.flush() }
        Task {
            await push.registerIfAllowed()
            await loadBlocked()
        }
    }

    func logout() async {
        let token = Keychain.sessionToken
        await push.unregister()
        if let token { await api.logout(token: token) }
        resetLocalState()
    }

    func accountDeleted() {
        resetLocalState()
        notice = "Аккаунт удалён"
    }

    private func handleUnauthorized() {
        guard phase != .signedOut, phase != .launching else { return }
        resetLocalState()
        notice = "Сессия истекла — войдите снова"
    }

    private func resetLocalState() {
        Keychain.sessionToken = nil
        realtime.stop()
        Outbox.shared.clear()
        chatList.reset()
        contacts.reset()
        calls.stopWatching()
        // История звонков живёт в памяти — без этого следующий аккаунт
        // на устройстве увидел бы чужие звонки.
        calls.history.clear()
        me = nil
        needsProfileSetup = false
        signUpMode = false
        blocked = []
        chatPath = []
        selectedTab = .chats
        LocalCache.clearAll()
        UNUserNotificationCenter.current().setBadgeCount(0, withCompletionHandler: nil)
        phase = .signedOut
    }

    // MARK: Жизненный цикл

    func scenePhaseChanged(_ scenePhase: ScenePhase) {
        let active = scenePhase == .active
        guard active != isActive else { return }
        isActive = active
        guard phase == .signedIn else { return }
        if active {
            realtime.start()
            chatList.start()
            calls.startWatching()
            Task { await Outbox.shared.flush() }
        } else {
            // В фоне поток не держим: iOS всё равно его оборвёт, новое приходит push.
            realtime.stop()
            chatList.stop()
            calls.stopWatching()
        }
    }

    // MARK: Навигация

    func openChat(_ chatId: String) {
        selectedTab = .chats
        chatPath = [.chat(chatId)]
    }

    func handleDeepLink(_ url: URL) {
        // kilin://chats — список чатов (виджет), kilin://chat/<chatId> — чат,
        // kilin://profile/<username> — ссылка на профиль (открывает личный чат).
        if url.scheme == "kilin", url.host == "chats" {
            selectedTab = .chats
            chatPath = []
            return
        }
        if url.scheme == "kilin", url.host == "profile" {
            let username = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
            guard !username.isEmpty, username != myUsername else { return }
            Task { await startChat(with: username) }
            return
        }
        guard url.scheme == "kilin", url.host == "chat" else { return }
        let id = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let decoded = id.removingPercentEncoding, !decoded.isEmpty { openChat(decoded) }
    }

    /// Открыть личный чат с пользователем (создаёт его при необходимости).
    func startChat(with username: String) async {
        do {
            let chatId = try await api.createDM(username: username)
            await chatList.refresh()
            openChat(chatId)
        } catch {
            notice = error.localizedDescription
        }
    }

    /// Звонок из «Недавних» телефона или через Siri.
    func handleCallIntent(_ activity: NSUserActivity) {
        guard let intent = activity.interaction?.intent as? INStartCallIntent,
              let handle = intent.contacts?.first?.personHandle?.value
        else { return }
        let name = handle.replacingOccurrences(of: "@", with: "")
        guard let chat = chatList.chats.first(where: { $0.isPersonal && ($0.name == name || $0.displayName == name) })
        else { return }
        calls.startCall(chatId: chat.id, name: chat.displayName, style: chat.style)
    }

    /// Позвонить собеседнику личного чата.
    func call(_ chat: ChatSummary) {
        guard chat.isPersonal else { return }
        calls.startCall(chatId: chat.id, name: chat.displayName, style: chat.style)
    }

    // MARK: Блокировки

    func loadBlocked() async {
        if let list = try? await api.blockedUsers() { blocked = Set(list) }
    }

    func setBlocked(_ username: String, _ value: Bool) async {
        do {
            try await api.setBlocked(username, blocked: value)
            if value { blocked.insert(username) } else { blocked.remove(username) }
            notice = value ? "Пользователь заблокирован" : "Пользователь разблокирован"
        } catch {
            notice = error.localizedDescription
        }
    }
}
