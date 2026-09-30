import SwiftUI
import Intents
import UserNotifications

/// Вкладки таб-бара: контакты, звонки, чаты и отдельный пузырёк
/// справа с аватаркой — свой профиль и настройки.
enum MainTab: Hashable {
    case contacts, calls, chats, profile
}

/// Переход к сообщению в чате (из поиска по всем чатам): открытый чат
/// догружает ленту и прокручивает к нему.
struct MessageJump: Equatable {
    var chatId: String
    var messageId: String
    var fromEnd: Int
}

enum ChatRoute: Hashable {
    case chat(String)
    case profile(String)
    case groupInfo(String)
    case channelInfo(String)

    var isChat: Bool {
        if case .chat = self { return true }
        return false
    }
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
    /// Чат откроется и прокрутит к этому сообщению.
    var pendingJump: MessageJump?
    /// Приглашение в группу по ссылке — лист «Вступить».
    var invite: InvitePreview?
    /// Публичный канал по ссылке или из поиска — лист «Подписаться».
    var channelCard: ChannelCard?
    /// Ссылку открыли до входа в аккаунт — покажем после.
    @ObservationIgnored private var inviteAfterSignIn: String?
    @ObservationIgnored private var channelAfterSignIn: String?
    /// Только что выбрал имя — показать шаг «Настройте профиль».
    var needsProfileSetup = false
    /// Экран входа в режиме регистрации (шаг 1 из 3 в индикаторе).
    var signUpMode = false
    /// Аккаунты на устройстве (активный и ещё один, не больше `SavedAccount.limit`).
    private(set) var accounts: [SavedAccount] = Keychain.savedAccounts
    /// Идёт вход во второй аккаунт: на экране входа есть «Отмена».
    private(set) var addingAccount = false
    /// Идёт переключение аккаунта — кнопки в списке аккаунтов недоступны.
    private(set) var switchingAccount = false
    /// К какому аккаунту вернуться, если вход во второй отменили.
    @ObservationIgnored private var accountBeforeAdding: SavedAccount?

    let api: APIClient
    let chatList: ChatListStore
    let contacts: ContactsStore
    let calls: CallManager
    let push: PushManager
    /// Тарифы Kilin Plus (покупка пока закрыта).
    let plans: PlanStore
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
        plans = PlanStore(api: api)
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
            // Приложение закрыли посреди входа во второй аккаунт —
            // возвращаемся в сохранённый.
            if let saved = accounts.first {
                await activate(saved)
            } else {
                phase = .signedOut
            }
            return
        }
        do {
            let profile = try await api.myProfile()
            applyProfile(profile)
        } catch let error as APIError where error.kind == .unauthorized {
            forgetActiveAccount()
            if let next = accounts.first {
                tearDownSession()
                await activate(next)
            } else {
                resetLocalState()
            }
        } catch {
            // Нет сети — открываемся из кэша, если он есть.
            if let me, !me.needsSetup {
                rememberActiveAccount(me)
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
        setSessionToken(response.session)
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
        rememberActiveAccount(profile)
        addingAccount = false
        accountBeforeAdding = nil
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
            rememberActiveAccount(profile)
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
        if let code = inviteAfterSignIn {
            inviteAfterSignIn = nil
            Task { await openInvite(code) }
        }
        if let username = channelAfterSignIn {
            channelAfterSignIn = nil
            Task { await openChannel(username: username) }
        }
    }

    /// Выход из активного аккаунта. Если на устройстве есть второй —
    /// переключаемся на него, иначе — экран входа.
    func logout() async {
        let token = Keychain.sessionToken
        await push.unregister()
        if let token { await api.logout(token: token) }
        forgetActiveAccount()
        await endSessionAndContinue(notice: nil)
    }

    func accountDeleted() {
        forgetActiveAccount()
        Task { await endSessionAndContinue(notice: L("Аккаунт удалён")) }
    }

    private func handleUnauthorized() {
        guard phase != .signedOut, phase != .launching, !switchingAccount else { return }
        forgetActiveAccount()
        Task { await endSessionAndContinue(notice: L("Сессия истекла — войдите снова")) }
    }

    /// Активный аккаунт закончил работу: открываем оставшийся, если он есть.
    private func endSessionAndContinue(notice: String?) async {
        guard let next = accounts.first else {
            resetLocalState()
            self.notice = notice
            return
        }
        tearDownSession()
        await activate(next)
        if let notice { self.notice = notice }
    }

    private func resetLocalState() {
        setSessionToken(nil)
        tearDownSession()
        addingAccount = false
        accountBeforeAdding = nil
        phase = .signedOut
    }

    /// Всё, что относится к активному аккаунту в памяти и в кэше.
    /// Сохранённые аккаунты не трогает.
    private func tearDownSession() {
        realtime.stop()
        Outbox.shared.clear()
        chatList.reset()
        contacts.reset()
        plans.reset()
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
    }

    // MARK: Несколько аккаунтов

    var canAddAccount: Bool {
        accounts.count < SavedAccount.limit && !addingAccount && !switchingAccount
    }

    /// Токен активного аккаунта — копия из Keychain, чтобы интерфейс
    /// замечал переключение.
    private(set) var activeAccountToken: String? = Keychain.sessionToken

    private func setSessionToken(_ token: String?) {
        Keychain.sessionToken = token
        activeAccountToken = token
    }

    /// Переключиться на другой сохранённый аккаунт. Токен проверяется заранее:
    /// нет сети — остаёмся в текущем, ничего не теряя.
    func switchAccount(to account: SavedAccount) async {
        guard account.token != Keychain.sessionToken, !switchingAccount else { return }
        guard calls.phase == .idle else {
            notice = L("Сначала завершите звонок")
            return
        }
        switchingAccount = true
        defer { switchingAccount = false }
        let profile: MyProfile
        do {
            profile = try await api.myProfile(token: account.token)
        } catch let error as APIError where error.kind == .unauthorized {
            forget(account.token)
            notice = L("Сессия @%@ истекла — добавьте аккаунт заново", "\(account.username)")
            return
        } catch {
            notice = error.localizedDescription
            return
        }
        // Уведомления приходят только активному аккаунту.
        await push.unregister()
        tearDownSession()
        setSessionToken(account.token)
        phase = .launching
        applyProfile(profile) // заодно запускает потоки и регистрирует push
        selectedTab = .profile
    }

    /// Войти или зарегистрироваться во втором аккаунте. Текущий остаётся
    /// в списке, вернуться к нему можно кнопкой «Отмена».
    func startAddingAccount() async {
        guard canAddAccount else { return }
        guard calls.phase == .idle else {
            notice = L("Сначала завершите звонок")
            return
        }
        accountBeforeAdding = accounts.first { $0.token == Keychain.sessionToken }
        await push.unregister()
        tearDownSession()
        setSessionToken(nil)
        addingAccount = true
        phase = .signedOut
    }

    /// Передумали добавлять аккаунт — возвращаемся в прежний.
    func cancelAddingAccount() async {
        guard addingAccount else { return }
        addingAccount = false
        let previous = accountBeforeAdding ?? accounts.first
        accountBeforeAdding = nil
        guard let previous else { return }
        await activate(previous)
    }

    /// Открыть сохранённый аккаунт после выхода, отмены или с экрана входа
    /// («Продолжить как…»). Без сети — несколько попыток, потом экран входа,
    /// аккаунт остаётся в списке.
    func resume(_ account: SavedAccount) async {
        guard phase == .signedOut || phase == .launching else { return }
        await activate(account)
    }

    private func activate(_ account: SavedAccount) async {
        setSessionToken(account.token)
        addingAccount = false
        accountBeforeAdding = nil
        phase = .launching
        for delay in [0.0, 2.0, 5.0] {
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            do {
                applyProfile(try await api.myProfile())
                return
            } catch let error as APIError where error.kind == .unauthorized {
                forget(account.token)
                resetLocalState()
                notice = L("Сессия @%@ истекла — войдите снова", "\(account.username)")
                return
            } catch {
                continue
            }
        }
        setSessionToken(nil)
        phase = .signedOut
        notice = L("Нет соединения с сервером")
    }

    /// Запомнить активный аккаунт (или обновить имя и аватар в списке).
    private func rememberActiveAccount(_ profile: MyProfile) {
        guard let token = Keychain.sessionToken else { return }
        let entry = SavedAccount(
            token: token,
            username: profile.username ?? "",
            fullName: profile.fullName,
            style: profile.style
        )
        var list = accounts
        if let index = list.firstIndex(where: { $0.token == token || (!entry.username.isEmpty && $0.username == entry.username) }) {
            guard list[index] != entry else { return }
            list[index] = entry
        } else {
            list.append(entry)
            // Вход сверх лимита (например, после сбоя) — вытесняем самый старый.
            if list.count > SavedAccount.limit { list.removeFirst(list.count - SavedAccount.limit) }
        }
        accounts = list
        Keychain.savedAccounts = list
    }

    private func forgetActiveAccount() {
        if let token = Keychain.sessionToken { forget(token) }
    }

    private func forget(_ token: String) {
        accounts.removeAll { $0.token == token }
        Keychain.savedAccounts = accounts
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
        // kilin://join/<код> — ссылка-приглашение в группу (страница /join/<код>).
        if url.scheme == "kilin", url.host == "join" {
            let code = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard !code.isEmpty else { return }
            if phase == .signedIn {
                Task { await openInvite(code) }
            } else {
                inviteAfterSignIn = code
            }
            return
        }
        // kilin://channel/<имя> — публичный канал (страница /c/<имя>).
        if url.scheme == "kilin", url.host == "channel" {
            let username = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard !username.isEmpty else { return }
            if phase == .signedIn {
                Task { await openChannel(username: username) }
            } else {
                channelAfterSignIn = username
            }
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

    /// Открыть чат на найденном сообщении (поиск по всем чатам).
    func openMessage(_ hit: GlobalSearchHit) {
        pendingJump = MessageJump(chatId: hit.chatId, messageId: hit.id, fromEnd: hit.fromEnd)
        if chatPath.last == .chat(hit.chatId) {
            // Чат уже открыт — пересоздаём экран, чтобы он подхватил переход.
            chatPath.removeLast()
            Task { @MainActor in self.chatPath.append(.chat(hit.chatId)) }
        } else {
            openChat(hit.chatId)
        }
    }

    /// Что за группа по ссылке: уже участник — сразу в чат, иначе лист «Вступить».
    func openInvite(_ code: String) async {
        do {
            let preview = try await api.invitePreview(code)
            if preview.isMember {
                openChat(preview.chatId)
            } else {
                invite = preview
            }
        } catch {
            notice = error.localizedDescription
        }
    }

    /// Публичный канал по имени: уже подписан — сразу в чат, иначе лист «Подписаться».
    func openChannel(username: String) async {
        do {
            presentChannel(try await api.channelCard(username))
        } catch {
            notice = error.localizedDescription
        }
    }

    func presentChannel(_ card: ChannelCard) {
        if card.isMember {
            openChat(card.chatId)
        } else {
            channelCard = card
        }
    }

    func joinChannel(_ card: ChannelCard) async {
        do {
            let chatId = try await api.joinChannel(card.username)
            channelCard = nil
            await chatList.refresh()
            openChat(chatId)
        } catch {
            notice = error.localizedDescription
        }
    }

    func joinInvite(_ preview: InvitePreview) async {
        do {
            let chatId = try await api.joinInvite(preview.code)
            invite = nil
            await chatList.refresh()
            openChat(chatId)
        } catch {
            notice = error.localizedDescription
        }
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
            notice = value ? L("Пользователь заблокирован") : L("Пользователь разблокирован")
        } catch {
            notice = error.localizedDescription
        }
    }
}
