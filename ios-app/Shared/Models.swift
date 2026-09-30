import Foundation

// Модели ответов сервера Kilin. Декодирование «мягкое»: отсутствующее поле
// получает значение по умолчанию, чтобы старые записи базы не роняли экран.

enum ChatKind: String, Codable, Hashable {
    /// `system` — «Системные уведомления»: только чтение, от Kilin.
    /// `channel` — канал: пишут админы, остальные читают.
    case dm, group, saved, system, channel

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ChatKind(rawValue: raw) ?? .dm
    }
}

enum AttachmentKind: String, Codable, Hashable {
    case image, video, audio

    var label: String {
        switch self {
        case .image: L("Фото")
        case .video: L("Видео")
        case .audio: L("Голосовое сообщение")
        }
    }

    var symbol: String {
        switch self {
        case .image: "photo"
        case .video: "video"
        case .audio: "mic"
        }
    }
}

/// Оформление аватарки: фото (data-URL), эмодзи, цвет, индекс градиента.
struct AvatarStyle: Codable, Hashable {
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?

    static let empty = AvatarStyle()
}

struct LastMessage: Codable, Hashable {
    var text: String
    var timestamp: Double
    var isOwn: Bool
    var read: Bool
    var attachment: AttachmentKind?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        timestamp = try c.decodeIfPresent(Double.self, forKey: .timestamp) ?? 0
        isOwn = try c.decodeIfPresent(Bool.self, forKey: .isOwn) ?? false
        read = try c.decodeIfPresent(Bool.self, forKey: .read) ?? false
        attachment = try? c.decodeIfPresent(AttachmentKind.self, forKey: .attachment)
    }

    init(text: String, timestamp: Double, isOwn: Bool, read: Bool, attachment: AttachmentKind?) {
        self.text = text
        self.timestamp = timestamp
        self.isOwn = isOwn
        self.read = read
        self.attachment = attachment
    }
}

/// Что делает собеседник: печатает, записывает голосовое или кружок.
struct TypingActivity: Codable, Hashable {
    enum Kind: String, Codable, Hashable {
        case text, voice, video

        init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .text
        }
    }

    var username: String
    var kind: Kind
}

struct ChatSummary: Codable, Identifiable, Hashable {
    var id: String
    var kind: ChatKind
    var name: String
    /// «Имя Фамилия» собеседника в личном чате, если он их указал.
    var fullName: String?
    var online: Bool
    var lastSeenAt: Double?
    /// Собеседник скрыл время захода — «был(а) недавно». Старый сервер не присылает.
    var lastSeenHidden: Bool
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var membersCount: Int
    var muted: Bool
    var typing: [String]
    /// То же, что `typing`, но с видом действия (старый сервер не присылает).
    var typingActivity: [TypingActivity]
    var lastMessage: LastMessage?
    var unread: Int
    var stranger: Bool
    var memberSince: Double?
    /// Закреплён вверху списка (общий для веба и iOS, хранится на сервере).
    var pinned: Bool
    /// Непрочитанные сообщения группы, где вас упомянули @логином.
    var mentions: Int
    /// Только у каналов: публичное имя, ваша роль, можно ли писать.
    var channel: ChannelBrief?
    /// Собеседник — бот (сервер до 10.2026 поля не присылает).
    var isBot: Bool

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decodeIfPresent(ChatKind.self, forKey: .kind) ?? .dm
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? L("Чат")
        fullName = try c.decodeIfPresent(String.self, forKey: .fullName)
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? false
        lastSeenAt = try c.decodeIfPresent(Double.self, forKey: .lastSeenAt)
        lastSeenHidden = try c.decodeIfPresent(Bool.self, forKey: .lastSeenHidden) ?? false
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        emoji = try c.decodeIfPresent(String.self, forKey: .emoji)
        color = try c.decodeIfPresent(String.self, forKey: .color)
        gradient = try c.decodeIfPresent(Int.self, forKey: .gradient)
        membersCount = try c.decodeIfPresent(Int.self, forKey: .membersCount) ?? 2
        muted = try c.decodeIfPresent(Bool.self, forKey: .muted) ?? false
        typing = try c.decodeIfPresent([String].self, forKey: .typing) ?? []
        typingActivity = (try? c.decodeIfPresent([TypingActivity].self, forKey: .typingActivity)) ?? []
        lastMessage = try c.decodeIfPresent(LastMessage.self, forKey: .lastMessage)
        unread = try c.decodeIfPresent(Int.self, forKey: .unread) ?? 0
        stranger = try c.decodeIfPresent(Bool.self, forKey: .stranger) ?? false
        memberSince = try c.decodeIfPresent(Double.self, forKey: .memberSince)
        pinned = try c.decodeIfPresent(Bool.self, forKey: .pinned) ?? false
        mentions = try c.decodeIfPresent(Int.self, forKey: .mentions) ?? 0
        channel = try? c.decodeIfPresent(ChannelBrief.self, forKey: .channel)
        isBot = try c.decodeIfPresent(Bool.self, forKey: .isBot) ?? false
    }

    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var isChannel: Bool { kind == .channel }
    /// Писать можно везде, кроме каналов, где нет права публикации, и «Системных уведомлений».
    var canPost: Bool { kind == .channel ? channel?.canPost == true : kind != .system }
    /// Чат с ИИ-ассистентом Kilin.
    var isAssistant: Bool { kind == .dm && name == KilinAssistant.username }
    var isSaved: Bool { kind == .saved }
    /// «Системные уведомления»: входы в аккаунт, завершённые сеансы. Писать туда нельзя.
    var isSystem: Bool { kind == .system }
    var displayName: String {
        if isAssistant { return KilinAssistant.displayName }
        if isSaved { return L("Избранное") }
        if isSystem { return L("Системные уведомления") }
        return fullName ?? name
    }
    /// Личный чат с настоящим человеком: можно позвонить, открыть профиль.
    var isPersonal: Bool { kind == .dm && !isAssistant }
    /// Чат с ботом: описание и команды бота, кнопка «Запустить», звонить нельзя.
    var isBotChat: Bool { kind == .dm && isBot }
}

/// ИИ-ассистент Kilin — бывший аккаунт «Поддержка». Логин `support`
/// остался прежним: так у всех сохранились чаты, а сервер узнаёт ассистента.
enum KilinAssistant {
    static let username = "support"
    static let displayName = "Kilin"
    /// Kilin можно писать длиннее, чем людям (`Palette.maxMessageLength`).
    static let maxPromptLength = 8000

    /// Чат с Kilin: `dm:<id пользователя>:support` (id в чате отсортированы).
    static func isChat(_ chatId: String) -> Bool {
        chatId.hasPrefix("dm:") && chatId.split(separator: ":").dropFirst().contains { $0 == username }
    }

    static func isKilin(_ username: String?) -> Bool {
        username == Self.username
    }
}

/// Согласие на передачу переписки с Kilin нейросети (App Store 5.1.2(i):
/// данные стороннему ИИ — только с явного разрешения). Хранится в группе
/// приложений: «Поделиться → Kilin» тоже должно его видеть.
enum AssistantConsent {
    private static let key = "kilin.assistant.consent"

    static var isGiven: Bool {
        get {
            if AppConfig.sharedDefaults.bool(forKey: key) { return true }
            // Прежние версии хранили согласие только у приложения — переносим.
            guard UserDefaults.standard.bool(forKey: key) else { return false }
            AppConfig.sharedDefaults.set(true, forKey: key)
            return true
        }
        set { AppConfig.sharedDefaults.set(newValue, forKey: key) }
    }
}

struct ReactionSummary: Codable, Hashable {
    var emoji: String
    var count: Int
    var mine: Bool
}

struct ReplyPreview: Codable, Hashable {
    var id: String
    var sender: String
    var text: String
    var attachment: AttachmentKind?
}

struct AttachmentInfo: Codable, Hashable {
    var kind: AttachmentKind
    var name: String
    var url: String
    /// Размер фото/видео в пикселях (если сервер его знает): рамка в ленте
    /// сразу нужной пропорции, и лента не прыгает после загрузки.
    var width: Int?
    var height: Int?
    /// Видеосообщение («кружок»): квадратное видео, лента рисует его кругом.
    /// Старый сервер поля не пришлёт — тогда это обычное видео.
    var round: Bool?

    var isRound: Bool { kind == .video && round == true }

    /// Подпись там, где нужен текст: превью, цитата ответа, VoiceOver.
    var label: String { isRound ? L("Видеосообщение") : kind.label }

    var aspectRatio: CGFloat? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return CGFloat(width) / CGFloat(height)
    }
}

enum DeliveryState: Hashable {
    case sent
    case sending
    case failed(String)
}

struct Message: Codable, Identifiable, Hashable {
    var id: String
    var text: String
    var timestamp: Double
    var sender: String
    var senderAvatar: String?
    var senderEmoji: String?
    var senderColor: String?
    var senderGradient: Int?
    var isOwn: Bool
    var read: Bool
    var reactions: [ReactionSummary]
    var reply: ReplyPreview?
    var attachment: AttachmentInfo?
    var edited: Bool
    var forwardedFrom: String?
    /// Расшифровка голосового — её делает iPhone и сохраняет на сервере.
    var transcript: String?
    /// Общий у фото и видео, отправленных одним альбомом: подряд идущие
    /// с одинаковым albumId лента показывает одной сеткой.
    var albumId: String?
    /// Только в каналах: уникальные просмотры и подпись автора (если включены подписи).
    var views: Int?
    var signature: String?
    /// Отправитель — бот (в группе рядом с именем стоит «бот»).
    var senderIsBot: Bool?
    /// Кнопки под сообщением бота: строки кнопок; нажатие — `APIClient.pressButton`.
    var buttons: [[MessageButton]]?

    // Только на устройстве: неотправленные сообщения и локальный файл вложения.
    var delivery: DeliveryState = .sent
    var localAttachmentURL: URL?

    enum CodingKeys: String, CodingKey {
        case id, text, timestamp, sender, senderAvatar, senderEmoji, senderColor, senderGradient
        case isOwn, read, reactions, reply, attachment, edited, forwardedFrom, transcript, albumId, views, signature
        case senderIsBot, buttons
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        timestamp = try c.decodeIfPresent(Double.self, forKey: .timestamp) ?? 0
        sender = try c.decodeIfPresent(String.self, forKey: .sender) ?? L("Пользователь")
        senderAvatar = try c.decodeIfPresent(String.self, forKey: .senderAvatar)
        senderEmoji = try c.decodeIfPresent(String.self, forKey: .senderEmoji)
        senderColor = try c.decodeIfPresent(String.self, forKey: .senderColor)
        senderGradient = try c.decodeIfPresent(Int.self, forKey: .senderGradient)
        isOwn = try c.decodeIfPresent(Bool.self, forKey: .isOwn) ?? false
        read = try c.decodeIfPresent(Bool.self, forKey: .read) ?? false
        reactions = try c.decodeIfPresent([ReactionSummary].self, forKey: .reactions) ?? []
        reply = try? c.decodeIfPresent(ReplyPreview.self, forKey: .reply)
        attachment = try? c.decodeIfPresent(AttachmentInfo.self, forKey: .attachment)
        edited = try c.decodeIfPresent(Bool.self, forKey: .edited) ?? false
        forwardedFrom = try c.decodeIfPresent(String.self, forKey: .forwardedFrom)
        transcript = try c.decodeIfPresent(String.self, forKey: .transcript)
        albumId = try c.decodeIfPresent(String.self, forKey: .albumId)
        views = try? c.decodeIfPresent(Int.self, forKey: .views)
        signature = try? c.decodeIfPresent(String.self, forKey: .signature)
        senderIsBot = try? c.decodeIfPresent(Bool.self, forKey: .senderIsBot)
        buttons = (try? c.decodeIfPresent([[MessageButton]].self, forKey: .buttons)).flatMap { rows in
            rows.isEmpty ? nil : rows
        }
    }

    /// Черновик своего сообщения, пока сервер его не подтвердил.
    init(pendingId: String, text: String, sender: String, reply: ReplyPreview?, attachmentKind: AttachmentKind?, localURL: URL?, mediaWidth: Int? = nil, mediaHeight: Int? = nil, round: Bool = false) {
        id = pendingId
        self.text = text
        timestamp = Date().timeIntervalSince1970 * 1000
        self.sender = sender
        isOwn = true
        read = false
        reactions = []
        self.reply = reply
        attachment = attachmentKind.map {
            AttachmentInfo(kind: $0, name: localURL?.lastPathComponent ?? L("файл"), url: "", width: mediaWidth, height: mediaHeight, round: round ? true : nil)
        }
        edited = false
        delivery = .sending
        localAttachmentURL = localURL
    }

    var date: Date { Date(timeIntervalSince1970: timestamp / 1000) }
    var senderStyle: AvatarStyle {
        AvatarStyle(avatar: senderAvatar, emoji: senderEmoji, color: senderColor, gradient: senderGradient)
    }
    var isPending: Bool { delivery != .sent }
    var previewText: String {
        if !text.isEmpty { return text }
        return attachment?.label ?? ""
    }
}

struct ChatMember: Codable, Identifiable, Hashable {
    var id: String
    var username: String?
    var fullName: String?
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var admin: Bool
    var online: Bool
    /// Только у админов канала: роль и права.
    var role: ChannelRole?
    var rights: ChannelRights?
    /// Участник — бот.
    var isBot: Bool?

    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var displayName: String {
        guard let username else { return fullName ?? L("Пользователь") }
        return username == KilinAssistant.username ? KilinAssistant.displayName : fullName ?? username
    }
}

struct ChatInfo: Codable, Hashable {
    var id: String
    var kind: ChatKind
    var title: String
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var membersCount: Int
    var muted: Bool
    var isAdmin: Bool
    /// Код ссылки-приглашения: только админу и если ссылку уже создали.
    var inviteCode: String?
    var members: [ChatMember]
    /// Только у каналов: имя, описание, настройки, ваша роль и права.
    var channel: ChannelInfo?
    /// Только у личного чата с ботом: чем бот полезен и его команды.
    var bot: BotInfo?

    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
}

// MARK: Боты

/// Команда бота — подсказка при вводе «/».
struct BotCommand: Codable, Identifiable, Hashable {
    var command: String
    var description: String

    var id: String { command }
}

/// Описание и команды бота (в информации о чате и в профиле бота).
struct BotInfo: Codable, Hashable {
    var description: String
    var commands: [BotCommand]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        commands = (try? c.decodeIfPresent([BotCommand].self, forKey: .commands)) ?? []
    }
}

/// Кнопка под сообщением бота: `data` уходит боту, `url` открывается ссылкой.
struct MessageButton: Codable, Hashable {
    var text: String
    var data: String?
    var url: String?

    /// Ссылка, которую можно открыть (только http и https).
    var link: URL? {
        guard let url, let value = URL(string: url), ["http", "https"].contains(value.scheme?.lowercased()) else { return nil }
        return value
    }
}

/// Ответ бота на нажатие кнопки: подсказка человеку.
struct ButtonAnswer: Decodable, Hashable {
    var text: String?
    var alert: Bool
    var url: String?

    private enum CodingKeys: String, CodingKey { case text, alert, url }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        alert =try c.decodeIfPresent(Bool.self, forKey: .alert) ?? false
        url = try c.decodeIfPresent(String.self, forKey: .url)
    }
}

struct ButtonPressResponse: Decodable {
    var answer: ButtonAnswer?
}

// MARK: Каналы

/// Роль в канале.
enum ChannelRole: String, Codable, Hashable {
    case owner, admin, subscriber

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ChannelRole(rawValue: raw) ?? .subscriber
    }

    var title: String {
        switch self {
        case .owner: L("Владелец")
        case .admin: L("Администратор")
        case .subscriber: L("Подписчик")
        }
    }
}

/// Права админа канала: публиковать, править и удалять чужие посты,
/// приглашать людей, управлять каналом.
struct ChannelRights: Codable, Hashable {
    var post = false
    var edit = false
    var delete = false
    var invite = false
    var manage = false

    static let all = ChannelRights(post: true, edit: true, delete: true, invite: true, manage: true)
    /// Права нового админа по умолчанию — как на сервере.
    static let standard = ChannelRights(post: true, edit: true, delete: true, invite: true, manage: false)

    init(post: Bool = false, edit: Bool = false, delete: Bool = false, invite: Bool = false, manage: Bool = false) {
        self.post = post
        self.edit = edit
        self.delete = delete
        self.invite = invite
        self.manage = manage
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        post = try c.decodeIfPresent(Bool.self, forKey: .post) ?? false
        edit = try c.decodeIfPresent(Bool.self, forKey: .edit) ?? false
        delete = try c.decodeIfPresent(Bool.self, forKey: .delete) ?? false
        invite = try c.decodeIfPresent(Bool.self, forKey: .invite) ?? false
        manage = try c.decodeIfPresent(Bool.self, forKey: .manage) ?? false
    }

    var isEmpty: Bool { !(post || edit || delete || invite || manage) }

    /// Тело запроса `setAdmin`.
    var body: [String: Bool] {
        ["post": post, "edit": edit, "delete": delete, "invite": invite, "manage": manage]
    }
}

/// Канал в списке чатов (`channel` у `ChatSummary`).
struct ChannelBrief: Codable, Hashable {
    var username: String?
    var role: ChannelRole
    var canPost: Bool
    /// Ваши права (у подписчика все выключены) и запрет пересылки постов.
    var rights: ChannelRights
    var protectedContent: Bool

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        username = try c.decodeIfPresent(String.self, forKey: .username)
        role = (try? c.decodeIfPresent(ChannelRole.self, forKey: .role)) ?? .subscriber
        canPost = try c.decodeIfPresent(Bool.self, forKey: .canPost) ?? false
        rights = (try? c.decodeIfPresent(ChannelRights.self, forKey: .rights)) ?? ChannelRights()
        protectedContent = try c.decodeIfPresent(Bool.self, forKey: .protectedContent) ?? false
    }
}

/// Экран «О канале» (`channel` у `ChatInfo`).
struct ChannelInfo: Codable, Hashable {
    var username: String?
    var description: String
    var signatures: Bool
    /// Автор запретил пересылку постов.
    var protectedContent: Bool
    var role: ChannelRole
    var rights: ChannelRights

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        username = try c.decodeIfPresent(String.self, forKey: .username)
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        signatures = try c.decodeIfPresent(Bool.self, forKey: .signatures) ?? false
        protectedContent = try c.decodeIfPresent(Bool.self, forKey: .protectedContent) ?? false
        role = (try? c.decodeIfPresent(ChannelRole.self, forKey: .role)) ?? .subscriber
        rights = (try? c.decodeIfPresent(ChannelRights.self, forKey: .rights)) ?? ChannelRights()
    }

    var isOwner: Bool { role == .owner }
    var isAdmin: Bool { role != .subscriber }
}

/// Публичная ссылка на канал — её же открывает `kilin://channel/<имя>`.
enum ChannelLink {
    static func url(_ username: String) -> URL {
        AppConfig.serverURL.appending(path: "c").appending(path: username)
    }
}

/// Карточка публичного канала: поиск, ссылка, просмотр без подписки.
struct ChannelCard: Codable, Identifiable, Hashable {
    var chatId: String
    var username: String
    var title: String
    var description: String
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var subscribers: Int
    var isMember: Bool

    var id: String { chatId }
    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        chatId = try c.decode(String.self, forKey: .chatId)
        username = try c.decodeIfPresent(String.self, forKey: .username) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? L("Канал")
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        emoji = try c.decodeIfPresent(String.self, forKey: .emoji)
        color = try c.decodeIfPresent(String.self, forKey: .color)
        gradient = try c.decodeIfPresent(Int.self, forKey: .gradient)
        subscribers = try c.decodeIfPresent(Int.self, forKey: .subscribers) ?? 0
        isMember = try c.decodeIfPresent(Bool.self, forKey: .isMember) ?? false
    }
}

struct ChannelResponse: Decodable { var channel: ChannelCard }
struct ChannelSearchResponse: Decodable { var channels: [ChannelCard] }
/// Посты публичного канала без подписки (`GET /api/channels/<имя>/messages`).
struct ChannelPostsResponse: Decodable {
    var channel: ChannelCard
    var messages: [Message]
}

/// Подписчик, админ или удалённый (чёрный список) в списке для админов.
struct ChannelPerson: Codable, Identifiable, Hashable {
    var id: String
    var username: String?
    var fullName: String?
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var role: ChannelRole?
    var rights: ChannelRights?

    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var displayName: String { fullName ?? username ?? L("Пользователь") }
}

struct ChannelPeopleResponse: Decodable {
    var members: [ChannelPerson]
    var total: Int
}

/// Кто может добавлять в группы (`groupInvites` в профиле).
enum GroupInvitePolicy: String, Codable, CaseIterable, Identifiable {
    case everyone, contacts, nobody

    var id: String { rawValue }

    var title: String {
        switch self {
        case .everyone: L("Все")
        case .contacts: L("Мои контакты")
        case .nobody: L("Никто")
        }
    }

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = GroupInvitePolicy(rawValue: raw) ?? .everyone
    }
}

/// Для кого действует настройка приватности — те же варианты, что у групп.
typealias PrivacyAudience = GroupInvitePolicy

/// Приватность (`privacy` в профиле): кто видит время захода, кто может
/// звонить, через сколько месяцев без входа удалить аккаунт (0 — никогда).
struct PrivacySettings: Codable, Hashable {
    var lastSeen: PrivacyAudience = .everyone
    var calls: PrivacyAudience = .everyone
    var accountTtlMonths: Int = 0

    /// Варианты срока самоудаления, как принимает сервер.
    static let ttlOptions = [1, 3, 6, 12, 0]

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        lastSeen = (try? c.decodeIfPresent(PrivacyAudience.self, forKey: .lastSeen)) ?? .everyone
        calls = (try? c.decodeIfPresent(PrivacyAudience.self, forKey: .calls)) ?? .everyone
        accountTtlMonths = (try? c.decodeIfPresent(Int.self, forKey: .accountTtlMonths)) ?? 0
    }
}

struct MyProfile: Codable, Hashable {
    var username: String?
    var firstName: String
    var lastName: String
    /// Свой номер в формате +79161234567.
    var phone: String?
    /// Пора пройти шаг «Как вас зовут»: нет логина или имени.
    var needsSetup: Bool
    var bio: String
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    /// Кто может добавлять в группы. Старый сервер не присылает — «все».
    var groupInvites: GroupInvitePolicy
    /// Приватность. Старый сервер не присылает — `nil`, раздел не показываем.
    var privacy: PrivacySettings?

    var style: AvatarStyle {
        get { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
        set {
            avatar = newValue.avatar
            emoji = newValue.emoji
            color = newValue.color
            gradient = newValue.gradient
        }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        username = try c.decodeIfPresent(String.self, forKey: .username)
        firstName = try c.decodeIfPresent(String.self, forKey: .firstName) ?? ""
        lastName = try c.decodeIfPresent(String.self, forKey: .lastName) ?? ""
        phone = try c.decodeIfPresent(String.self, forKey: .phone)
        // Старый сервер поля не знает: тогда достаточно логина.
        needsSetup = try c.decodeIfPresent(Bool.self, forKey: .needsSetup) ?? (username == nil)
        bio = try c.decodeIfPresent(String.self, forKey: .bio) ?? ""
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        emoji = try c.decodeIfPresent(String.self, forKey: .emoji)
        color = try c.decodeIfPresent(String.self, forKey: .color)
        gradient = try c.decodeIfPresent(Int.self, forKey: .gradient)
        groupInvites = (try? c.decodeIfPresent(GroupInvitePolicy.self, forKey: .groupInvites)) ?? .everyone
        privacy = try? c.decodeIfPresent(PrivacySettings.self, forKey: .privacy)
    }

    var fullName: String? { PersonName.full(firstName, lastName) }
    /// Как показывать себя: имя или логин.
    var displayName: String { fullName ?? username ?? "" }
}

struct PublicProfile: Codable, Hashable {
    var username: String
    var fullName: String?
    /// Номер виден, только если владелец добавил вас в контакты.
    var phone: String?
    var bio: String
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var memberSince: Double?
    var online: Bool
    var lastSeenAt: Double?
    /// Человек скрыл время захода — «был(а) недавно».
    var lastSeenHidden: Bool
    /// Вы добавили этого человека в контакты.
    var isContact: Bool
    /// Это бот: описание и команды в `bot`.
    var isBot: Bool
    var bot: BotInfo?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        username = try c.decode(String.self, forKey: .username)
        fullName = try c.decodeIfPresent(String.self, forKey: .fullName)
        phone = try c.decodeIfPresent(String.self, forKey: .phone)
        bio = try c.decodeIfPresent(String.self, forKey: .bio) ?? ""
        avatar = try c.decodeIfPresent(String.self, forKey: .avatar)
        emoji = try c.decodeIfPresent(String.self, forKey: .emoji)
        color = try c.decodeIfPresent(String.self, forKey: .color)
        gradient = try c.decodeIfPresent(Int.self, forKey: .gradient)
        memberSince = try c.decodeIfPresent(Double.self, forKey: .memberSince)
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? false
        lastSeenAt = try c.decodeIfPresent(Double.self, forKey: .lastSeenAt)
        lastSeenHidden = try c.decodeIfPresent(Bool.self, forKey: .lastSeenHidden) ?? false
        isContact = try c.decodeIfPresent(Bool.self, forKey: .isContact) ?? false
        isBot = try c.decodeIfPresent(Bool.self, forKey: .isBot) ?? false
        bot = try? c.decodeIfPresent(BotInfo.self, forKey: .bot)
    }

    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var displayName: String { username == KilinAssistant.username ? KilinAssistant.displayName : fullName ?? username }
}

/// Человек из «Контактов».
struct Contact: Codable, Identifiable, Hashable {
    var username: String
    var fullName: String?
    /// Номер виден, только если он сам добавил вас в контакты.
    var phone: String?
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var online: Bool
    var lastSeenAt: Double?
    /// Скрыл время захода. Опционально: старый сервер не присылает.
    var lastSeenHidden: Bool?

    var id: String { username }
    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var displayName: String { username == KilinAssistant.username ? KilinAssistant.displayName : fullName ?? username }
}

struct UserSearchResult: Codable, Identifiable, Hashable {
    var username: String
    var fullName: String?
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var online: Bool
    /// Бот (сервер присылает поле только у ботов).
    var isBot: Bool?

    var id: String { username }
    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var displayName: String { username == KilinAssistant.username ? KilinAssistant.displayName : fullName ?? username }
}

// MARK: - Звонки

struct SessionDescription: Codable, Hashable {
    var type: String
    var sdp: String
}

struct IceCandidateDTO: Codable, Hashable {
    var candidate: String
    var sdpMid: String?
    var sdpMLineIndex: Int32?
}

enum CallStatus: String, Codable {
    case ringing, active, ended
}

struct CallInfo: Codable, Hashable {
    var id: String
    var chatId: String
    var status: CallStatus
    var role: String // "from" | "to"
    var rev: Int
    var endedBy: String?
    var lost: Bool
    /// Никто не взял трубку за 45 с (сервер до 09.2026 не присылает).
    var unanswered: Bool?
    /// Принимающий просит звонящего перезапустить соединение.
    var restartSeq: Int?
    var offer: SessionDescription?
    var answer: SessionDescription?

    var isCaller: Bool { role == "from" }
}

struct CallPoll: Codable {
    var call: CallInfo?
    var ice: [IceCandidateDTO]
}

struct IceServerDTO: Codable {
    var urls: [String]
    var username: String?
    var credential: String?

    enum CodingKeys: String, CodingKey { case urls, username, credential }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let list = try? c.decode([String].self, forKey: .urls) {
            urls = list
        } else {
            urls = [try c.decode(String.self, forKey: .urls)]
        }
        username = try c.decodeIfPresent(String.self, forKey: .username)
        credential = try c.decodeIfPresent(String.self, forKey: .credential)
    }
}

// MARK: - Ответы API

struct AuthResponse: Decodable {
    var needsUsername: Bool
    var session: String
}

struct OKResponse: Decodable {}

struct UsernameAvailability: Decodable {
    var available: Bool
    var reason: String?
}

struct ChatsResponse: Decodable {
    var chats: [ChatSummary]
    var folders: [ChatFolder]?
}
struct MessagesResponse: Decodable {
    var messages: [Message]
    var typing: [String]
    var typingActivity: [TypingActivity]?
    var total: Int?
    var pinned: [PinnedMessage]?
    var scheduled: [ScheduledMessage]?
}
/// id — сообщение ушло; scheduledId — стало отложенным.
struct SendResponse: Decodable {
    var id: String?
    var scheduledId: String?
    var sendAt: Double?
}
struct FoldersResponse: Decodable { var folders: [ChatFolder] }
struct SearchResponse: Decodable { var results: [SearchHit] }
struct CreateChatResponse: Decodable {
    var chatId: String
    /// Кого не удалось добавить в новую группу — готовый текст (новый сервер).
    var notice: String?
}
/// `addMembers`: добавленные и пропущенные (запретили приглашения).
struct AddMembersResponse: Decodable {
    var added: [String]?
    var skipped: [String]?
}
struct InviteLinkResponse: Decodable { var code: String }

/// Группа по ссылке-приглашению (`GET /api/invite/<код>`).
struct InvitePreview: Codable, Identifiable, Hashable {
    /// `group` или `channel` (старый сервер вида не присылает — группа).
    var kind: String?
    /// Описание канала.
    var description: String?
    var code: String
    var chatId: String
    var title: String
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?
    var membersCount: Int
    var isMember: Bool

    var id: String { code }
    var isChannel: Bool { kind == "channel" }
    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
}
struct InviteResponse: Decodable { var invite: InvitePreview }

/// Прочитавший своё сообщение участник группы.
struct MessageReader: Codable, Identifiable, Hashable {
    var username: String
    var fullName: String?
    var avatar: String?
    var emoji: String?
    var color: String?
    var gradient: Int?

    var id: String { username }
    var style: AvatarStyle { AvatarStyle(avatar: avatar, emoji: emoji, color: color, gradient: gradient) }
    var displayName: String { fullName ?? username }
}
struct ReadersResponse: Decodable {
    var readers: [MessageReader]
    /// Сколько участников могли прочитать.
    var total: Int?
}
struct ChatInfoResponse: Decodable { var chat: ChatInfo }
struct ProfileResponse: Decodable { var profile: MyProfile }
struct PublicProfileResponse: Decodable {
    var own: Bool
    var profile: PublicProfile
}
struct UsersResponse: Decodable { var users: [UserSearchResult] }
struct ContactsResponse: Decodable { var contacts: [Contact] }
struct ContactResponse: Decodable { var contact: Contact }
struct IceServersResponse: Decodable {
    var iceServers: [IceServerDTO]
    /// "relay" — звук только через TURN сервера (настройка TURN_FORCE_RELAY).
    var iceTransportPolicy: String?

    var relayOnly: Bool { iceTransportPolicy == "relay" }
}
struct StartCallResponse: Decodable {
    struct Started: Decodable { var id: String }
    var call: Started?
}
struct ReofferResponse: Decodable { var rev: Int? }
struct BlockedResponse: Decodable { var usernames: [String] }

// MARK: - Закрепы, отложенные, поиск, папки

/// Закреплённое сообщение для плашки над лентой.
struct PinnedMessage: Codable, Identifiable, Hashable {
    var id: String
    var text: String
    var sender: String
    var attachment: AttachmentKind?
    var timestamp: Double
}

/// Своё отложенное сообщение в открытом чате.
struct ScheduledMessage: Codable, Identifiable, Hashable {
    var id: String
    var text: String
    var sendAt: Double
    var attachment: AttachmentKind?
    var replyTo: String?

    var date: Date { Date(timeIntervalSince1970: sendAt / 1000) }
}

/// Совпадение поиска по всей истории чата. fromEnd — сколько сообщений
/// после найденного: по нему видно, сколько догрузить, чтобы до него дойти.
struct SearchHit: Codable, Identifiable, Hashable {
    var id: String
    var text: String
    var sender: String
    var isOwn: Bool
    var timestamp: Double
    var attachment: AttachmentKind?
    var fromEnd: Int

    var date: Date { Date(timeIntervalSince1970: timestamp / 1000) }
}

/// Совпадение поиска по всем чатам (`GET /api/search`).
struct GlobalSearchHit: Codable, Identifiable, Hashable {
    var chatId: String
    var chatKind: ChatKind
    var chatName: String
    var id: String
    var text: String
    var sender: String
    var isOwn: Bool
    var timestamp: Double
    var attachment: AttachmentKind?
    var fromEnd: Int

    var date: Date { Date(timeIntervalSince1970: timestamp / 1000) }
}
struct GlobalSearchResponse: Decodable { var results: [GlobalSearchHit] }

/// Папка чатов (общая с веб-версией).
struct ChatFolder: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var emoji: String?
    var chatIds: [String]
}

// MARK: - Устройства

/// Сеанс входа в аккаунт на каком-то устройстве (`GET /api/auth/sessions`).
struct DeviceSession: Codable, Identifiable, Hashable {
    var id: String
    var device: String?
    var system: String?
    var app: String?
    var ip: String?
    /// Миллисекунды с 1970 года.
    var createdAt: Double
    var lastActiveAt: Double
    var current: Bool

    var title: String { device ?? L("Неизвестное устройство") }
    var subtitle: String { [app, system].compactMap { $0 }.joined(separator: " · ") }
}

/// Модели нейросети для Kilin (`GET /api/assistant/models`).
struct AssistantModelsResponse: Decodable {
    var models: [String]
    /// Выбранная пользователем модель; nil — по умолчанию (`default`).
    var current: String?
    var `default`: String
}

// MARK: Тарифы (Kilin Plus)

/// Возможность тарифа: `icon` — имя значка SF Symbols.
struct PlanFeature: Decodable, Hashable, Identifiable {
    var id: String
    var icon: String
    var title: String
    var text: String
}

struct PlanPrice: Decodable, Hashable {
    var amount: Int
    var currency: String
    var period: String

    /// «349 ₽» — сервер пока отдаёт только рубли.
    var formatted: String { "\(amount) ₽" }
}

struct PlanInfo: Decodable, Hashable, Identifiable {
    var id: String
    var name: String
    var tagline: String
    /// nil — бесплатный.
    var price: PlanPrice?
    var features: [PlanFeature]
}

/// Строка сравнения тарифов: значение — `yes`, `no` или короткий текст.
struct PlanCompareRow: Decodable, Hashable, Identifiable {
    var title: String
    var free: String
    var plus: String

    var id: String { title }
}

struct PlanPurchase: Decodable, Hashable {
    /// false — купить пока нельзя (кнопка неактивна, `note` объясняет почему).
    var available: Bool
    var note: String
}

struct CurrentPlan: Decodable, Hashable {
    var id: String
    /// Конец оплаченного периода, мс Unix; nil — бессрочно / бесплатный.
    var until: Double?

    var untilDate: Date? { until.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

/// Сколько ответов Kilin человек получил (по московскому времени).
struct PlanUsage: Decodable, Hashable {
    var answersToday: Int
    var answersMonth: Int
}

/// Тарифы Kilin (`GET /api/plan`): каталог, текущий тариф, использование.
struct PlanOverview: Decodable, Hashable {
    /// false — экран тарифов в приложении скрыт (`KILIN_PLANS_HIDDEN=1` на сервере).
    var visible: Bool
    var current: CurrentPlan
    var plans: [PlanInfo]
    var compare: [PlanCompareRow]
    var purchase: PlanPurchase
    var footnote: String
    /// Человек просил сообщить об открытии покупки.
    var notify: Bool
    var usage: PlanUsage

    var free: PlanInfo { plans.first { $0.id == "free" } ?? Self.fallback.plans[0] }
    var plus: PlanInfo { plans.first { $0.id == "plus" } ?? Self.fallback.plans[1] }
    var hasPlus: Bool { current.id == "plus" }
}

extension PlanOverview {
    /// Мягкое декодирование: старый сервер или неполный ответ не оставляют
    /// экран пустым — недостающее берётся из встроенного каталога.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let base = Self.fallback
        visible = (try? c.decodeIfPresent(Bool.self, forKey: .visible)) ?? true
        current = (try? c.decodeIfPresent(CurrentPlan.self, forKey: .current)) ?? base.current
        let plans = (try? c.decodeIfPresent([PlanInfo].self, forKey: .plans)) ?? []
        self.plans = plans.contains { $0.id == "plus" } ? plans : base.plans
        let compare = (try? c.decodeIfPresent([PlanCompareRow].self, forKey: .compare)) ?? []
        self.compare = compare.isEmpty ? base.compare : compare
        purchase = (try? c.decodeIfPresent(PlanPurchase.self, forKey: .purchase)) ?? base.purchase
        footnote = (try? c.decodeIfPresent(String.self, forKey: .footnote)) ?? base.footnote
        notify = (try? c.decodeIfPresent(Bool.self, forKey: .notify)) ?? false
        usage = (try? c.decodeIfPresent(PlanUsage.self, forKey: .usage)) ?? base.usage
    }

    private enum CodingKeys: String, CodingKey {
        case visible, current, plans, compare, purchase, footnote, notify, usage
    }

    /// Встроенный каталог — зеркало серверного (`src/lib/plans.ts`): виден, пока
    /// сервер не ответил, и на серверах без `/api/plan`. Покупка закрыта.
    static let fallback = PlanOverview(
        visible: true,
        current: CurrentPlan(id: "free", until: nil),
        plans: [
            PlanInfo(
                id: "free",
                name: L("Бесплатный"),
                tagline: L("Всё для общения и ИИ-ассистент для повседневных вопросов"),
                price: nil,
                features: [
                    PlanFeature(id: "chats", icon: "bubble.left.and.bubble.right", title: L("Чаты, группы и звонки"), text: L("Сообщения, фото, видео, голосовые и кружки, звонки один на один.")),
                    PlanFeature(id: "assistant", icon: "sparkles", title: L("Kilin — ИИ-ассистент"), text: L("Отвечает на вопросы, понимает фото и голосовые, ищет в интернете.")),
                    PlanFeature(id: "privacy", icon: "lock", title: L("Приватность"), text: L("Скрытое время захода, контроль звонков и приглашений, самоудаление аккаунта.")),
                ]
            ),
            PlanInfo(
                id: "plus",
                name: "Kilin Plus",
                tagline: L("Умнее, глубже и приватнее"),
                price: PlanPrice(amount: 349, currency: "RUB", period: "month"),
                features: [
                    PlanFeature(id: "smart", icon: "brain.head.profile", title: L("Умный режим"), text: L("Более точные и развёрнутые ответы, лучше справляется со сложными задачами и фото.")),
                    PlanFeature(id: "research", icon: "text.magnifyingglass", title: L("Режим «Исследование»"), text: L("Kilin изучает вопрос по нескольким сайтам и собирает ответ со ссылками на источники.")),
                    PlanFeature(id: "volume", icon: "infinity", title: L("Больше ответов"), text: L("Увеличенный ежемесячный объём для Kilin — хватит на общение каждый день.")),
                    PlanFeature(id: "relay", icon: "eye.slash", title: L("Звонки со скрытым IP"), text: L("Звонок идёт через сервер Kilin: собеседник не узнает ваш IP-адрес.")),
                    PlanFeature(id: "themes", icon: "paintpalette", title: L("Темы и иконки Plus"), text: L("Эксклюзивные темы чатов, обои и значки приложения.")),
                ]
            ),
        ],
        compare: [
            PlanCompareRow(title: L("Чаты, группы и звонки"), free: "yes", plus: "yes"),
            PlanCompareRow(title: L("ИИ-ассистент Kilin"), free: L("Базовый"), plus: L("Расширенный")),
            PlanCompareRow(title: L("Умный режим"), free: "no", plus: "yes"),
            PlanCompareRow(title: L("Режим «Исследование»"), free: "no", plus: "yes"),
            PlanCompareRow(title: L("Звонки со скрытым IP"), free: "no", plus: "yes"),
            PlanCompareRow(title: L("Темы и иконки Plus"), free: "no", plus: "yes"),
        ],
        purchase: PlanPurchase(available: false, note: L("Покупка пока недоступна. Мы сообщим, когда откроется.")),
        footnote: L("Состав и стоимость тарифов могут измениться до открытия покупки. Основные функции мессенджера останутся бесплатными."),
        notify: false,
        usage: PlanUsage(answersToday: 0, answersMonth: 0)
    )
}

struct DeviceSessionsResponse: Codable {
    var sessions: [DeviceSession]
    /// false — на этом устройстве вошли меньше суток назад, завершать чужие нельзя.
    var canTerminate: Bool
}
