import Testing
import Foundation
@testable import Kilin

@MainActor
@Suite("Модели сервера")
struct ModelDecodingTests {
    @Test func decodesChatSummaryWithDefaults() throws {
        let json = """
        {"chats":[{"id":"dm:a:b","name":"alice","online":true,"lastSeenAt":null,
        "avatar":null,"emoji":"🦊","color":null,"gradient":3,"membersCount":2,"muted":false,
        "typing":["alice"],"lastMessage":{"text":"привет","timestamp":1790000000000,"isOwn":false,
        "read":false,"attachment":null},"unread":2,"stranger":true,"memberSince":1780000000000}]}
        """
        let response = try JSONDecoder().decode(ChatsResponse.self, from: Data(json.utf8))
        let chat = try #require(response.chats.first)
        #expect(chat.kind == .dm) // старые записи без kind — личные чаты
        #expect(chat.style.emoji == "🦊")
        #expect(chat.style.gradient == 3)
        #expect(chat.unread == 2)
        #expect(chat.stranger)
        #expect(chat.lastMessage?.text == "привет")
    }

    @Test func decodesMessageWithAttachmentAndReply() throws {
        let json = """
        {"messages":[{"id":"m1","text":"**жирный**","timestamp":1790000000000,"sender":"bob",
        "senderAvatar":null,"senderEmoji":null,"senderColor":"#2563eb","senderGradient":null,
        "isOwn":true,"read":true,"reactions":[{"emoji":"👍","count":2,"mine":true}],
        "reply":{"id":"m0","sender":"alice","text":"Фото","attachment":"image"},
        "attachment":{"kind":"audio","name":"voice.m4a","url":"/api/chats/dm%3Aa%3Ab/messages/m1/media"},
        "edited":true,"forwardedFrom":"carol"}],"typing":[],"total":10}
        """
        let response = try JSONDecoder().decode(MessagesResponse.self, from: Data(json.utf8))
        let message = try #require(response.messages.first)
        #expect(message.attachment?.kind == .audio)
        #expect(message.reply?.attachment == .image)
        #expect(message.reactions.first?.mine == true)
        #expect(message.edited)
        #expect(message.forwardedFrom == "carol")
        #expect(message.delivery == .sent)
        #expect(response.total == 10)
    }

    @Test func decodesCallPollAndIceServers() throws {
        let poll = try JSONDecoder().decode(CallPoll.self, from: Data("""
        {"call":{"id":"c1","chatId":"dm:a:b","status":"ringing","role":"to","rev":0,"endedBy":null,
        "lost":false,"offer":{"type":"offer","sdp":"v=0"},"answer":null},
        "ice":[{"candidate":"candidate:1 1 udp 1 1.2.3.4 5 typ host","sdpMid":"0","sdpMLineIndex":0}]}
        """.utf8))
        #expect(poll.call?.isCaller == false)
        #expect(poll.call?.offer?.sdp == "v=0")
        #expect(poll.ice.count == 1)

        let servers = try JSONDecoder().decode(IceServersResponse.self, from: Data("""
        {"iceServers":[{"urls":"stun:stun.l.google.com:19302"},
        {"urls":["turn:a:3478","turns:a:443"],"username":"u","credential":"p"}]}
        """.utf8))
        #expect(servers.iceServers[0].urls == ["stun:stun.l.google.com:19302"])
        #expect(servers.iceServers[1].urls.count == 2)
        // Старый сервер: ни политики, ни новых полей звонка.
        #expect(!servers.relayOnly)
        #expect(poll.call?.unanswered == nil)
        #expect(poll.call?.restartSeq == nil)
    }

    @Test func decodesCallRecoveryFields() throws {
        let poll = try JSONDecoder().decode(CallPoll.self, from: Data("""
        {"call":{"id":"c1","chatId":"dm:a:b","status":"ended","role":"from","rev":2,"endedBy":"from",
        "lost":false,"unanswered":true,"restartSeq":3,"offer":null,"answer":null},"ice":[]}
        """.utf8))
        #expect(poll.call?.unanswered == true)
        #expect(poll.call?.restartSeq == 3)

        let servers = try JSONDecoder().decode(IceServersResponse.self, from: Data("""
        {"iceServers":[{"urls":["turn:a:3478?transport=udp"],"username":"1790000000:u1","credential":"x"}],
        "iceTransportPolicy":"relay"}
        """.utf8))
        #expect(servers.relayOnly)
    }
}

@MainActor
@Suite("Вспомогательное")
struct HelperTests {
    @Test func encodesChatIdSegments() {
        #expect(APIClient.segment("dm:abc:def") == "dm%3Aabc%3Adef")
        #expect(APIClient.segment("grp:12ab") == "grp%3A12ab")
    }

    @Test func dataURLRoundTrip() throws {
        let data = Data([1, 2, 3, 4, 5])
        let url = DataURL.make(mime: "image/jpeg", data: data)
        #expect(url.hasPrefix("data:image/jpeg;base64,"))
        #expect(DataURL.decode(url) == data)
        #expect(DataURL.length(mime: "image/jpeg", byteCount: data.count) == url.count)
    }

    @Test func avatarBackgroundPrefersGradient() {
        let style = AvatarStyle(avatar: nil, emoji: "😀", color: "#dc2626", gradient: 1)
        #expect(Palette.background(for: style) != nil)
        #expect(Palette.gradient(99) == nil)
    }

    @Test func russianPlurals() {
        #expect(Formatters.members(1) == "1 участник")
        #expect(Formatters.members(3) == "3 участника")
        #expect(Formatters.members(11) == "11 участников")
        #expect(Formatters.members(22) == "22 участника")
        #expect(Formatters.chatCount(0) == "пусто")
        #expect(Formatters.chatCount(1) == "1 чат")
        #expect(Formatters.chatCount(4) == "4 чата")
        #expect(Formatters.chatCount(12) == "12 чатов")
    }

    @Test func chatFilterSurvivesStorage() {
        for filter in [ChatFilter.all, .unread, .personal, .groups, .folder("f1a2b3")] {
            #expect(ChatFilter(storageKey: filter.storageKey) == filter)
        }
        #expect(ChatFilter(storageKey: "что-то старое") == .all)
    }

    @Test func folderNameLimitCountsUTF16() {
        #expect(FolderEditorView.limitName("Работа") == "Работа")
        let long = String(repeating: "а", count: 30)
        #expect(FolderEditorView.limitName(long).utf16.count == FolderEditorView.nameLimit)
        // Эмодзи — два UTF-16: не режем пополам.
        let emoji = String(repeating: "а", count: 23) + "💼"
        #expect(FolderEditorView.limitName(emoji) == String(repeating: "а", count: 23))
    }

    @Test func markdownBlocksSplitCode() {
        let blocks = MarkdownText.blocks("текст\n```swift\nlet x = 1\n```\nещё")
        #expect(blocks.count == 3)
        #expect(blocks[1] == .code(language: "swift", code: "let x = 1", closed: true))
    }

    @MainActor
    @Test func dayGroupingMakesRuns() throws {
        let json = """
        [{"id":"1","text":"a","timestamp":1790000000000,"sender":"x","isOwn":false},
         {"id":"2","text":"b","timestamp":1790000060000,"sender":"x","isOwn":false},
         {"id":"3","text":"c","timestamp":1790000120000,"sender":"me","isOwn":true}]
        """
        let messages = try JSONDecoder().decode([Message].self, from: Data(json.utf8))
        let sections = ChatTimeline.sections(messages)
        let rows = sections.flatMap(\.rows)
        #expect(rows.count == 3)
        #expect(rows[0].first && !rows[0].last)
        #expect(!rows[1].first && rows[1].last)
        #expect(rows[2].first && rows[2].last)
    }

    @Test func timelineKeepsLocalIdForConfirmedMessage() throws {
        let json = """
        [{"id":"srv-1","text":"привет","timestamp":1790000000000,"sender":"me","isOwn":true}]
        """
        let messages = try JSONDecoder().decode([Message].self, from: Data(json.utf8))
        let rows = ChatTimeline.sections(messages, stableIds: ["srv-1": "local-1"]).flatMap(\.rows)
        #expect(rows.map(\.id) == ["local-1"])
        #expect(rows[0].message.id == "srv-1")
    }

    @MainActor
    @Test func albumBecomesOneRow() throws {
        let photo = #"{"kind":"image","name":"p.jpg","url":"/m"}"#
        let json = """
        [{"id":"1","text":"подпись","timestamp":1790000000000,"sender":"me","isOwn":true,"albumId":"alb-12345","attachment":\(photo)},
         {"id":"2","text":"","timestamp":1790000001000,"sender":"me","isOwn":true,"albumId":"alb-12345","attachment":\(photo)},
         {"id":"3","text":"","timestamp":1790000002000,"sender":"me","isOwn":true,"albumId":"alb-12345","attachment":\(photo)},
         {"id":"4","text":"","timestamp":1790000003000,"sender":"me","isOwn":true,"albumId":"alb-other","attachment":\(photo)},
         {"id":"5","text":"после","timestamp":1790000004000,"sender":"me","isOwn":true}]
        """
        let messages = try JSONDecoder().decode([Message].self, from: Data(json.utf8))
        let rows = ChatTimeline.sections(messages).flatMap(\.rows)
        #expect(rows.map(\.message.id) == ["1", "4", "5"])
        #expect(rows[0].album.map(\.id) == ["1", "2", "3"])
        #expect(rows[0].message.text == "подпись")
        #expect(rows[1].album.isEmpty)
        #expect(rows[0].first && !rows[0].last)
        #expect(!rows[2].first && rows[2].last)
    }

    @Test func albumLayoutRows() {
        #expect(AlbumLayout.rows(2) == [2])
        #expect(AlbumLayout.rows(3) == [1, 2])
        #expect(AlbumLayout.rows(4) == [2, 2])
        #expect(AlbumLayout.rows(5) == [2, 3])
        #expect(AlbumLayout.rows(7) == [2, 2, 3])
        #expect(AlbumLayout.rows(10) == [2, 2, 3, 3])
        for count in 2...10 { #expect(AlbumLayout.rows(count).reduce(0, +) == count) }
    }

    @Test(arguments: [
        ("👍", true), ("❤️", true), ("😂🔥🎉", true), ("👨‍👩‍👧", true), ("1️⃣", true),
        ("😂😂😂😂", false), ("ок 👍", false), ("1", false), ("12", false), ("", false),
    ])
    func jumboEmoji(text: String, expected: Bool) {
        #expect(Emoji.isJumbo(text) == expected)
    }

    @Test func serverAddressIsFixedHTTPS() {
        #expect(AppConfig.serverURL.scheme == "https")
        #expect(AppConfig.serverURL.host()?.contains("example.com") == false)
    }
}

@MainActor
@Suite("Темы оформления")
struct ThemeTests {
    private func makeStore() -> ThemeStore {
        let defaults = UserDefaults(suiteName: "theme-tests-\(UUID().uuidString)")!
        return ThemeStore(defaults: defaults)
    }

    @Test func defaultsToSystemAppearanceAndClassicTheme() {
        let store = makeStore()
        #expect(store.appearance == .system)
        #expect(store.current.id == ChatTheme.classic.id)
    }

    @Test func persistsAppearanceAndCustomThemes() {
        let defaults = UserDefaults(suiteName: "theme-tests-\(UUID().uuidString)")!
        let store = ThemeStore(defaults: defaults)
        store.appearance = .light
        var theme = ChatTheme.draft(from: .classic)
        theme.name = "  Ночь  "
        theme.outgoing = ["#0f2027", "#2c5364"]
        store.save(theme)

        let reloaded = ThemeStore(defaults: defaults)
        #expect(reloaded.appearance == .light)
        #expect(reloaded.current.id == theme.id)
        #expect(reloaded.current.name == "Ночь")
        #expect(reloaded.current.outgoing == ["#0f2027", "#2c5364"])
    }

    @Test func deletingSelectedThemeFallsBackToClassic() {
        let store = makeStore()
        let theme = ChatTheme.draft(from: .classic)
        store.save(theme)
        store.delete(theme)
        #expect(store.customThemes.isEmpty)
        #expect(store.current.id == ChatTheme.classic.id)
    }

    @Test func picksReadableTextColorForBubbles() {
        #expect(ChatTheme.isLight(["#fee140", "#fecfef"]))
        #expect(!ChatTheme.isLight(["#0f2027", "#2c5364"]))
        #expect(abs((ChatTheme.luminance("#ffffff") ?? 0) - 1) < 0.001)
        #expect(ChatTheme.rgb("oops") == nil)
    }

    @Test func gradientAngleFollowsCSS() {
        let (start, end) = ChatTheme.points(angle: 90)
        #expect(abs(start.x - 0) < 0.001 && abs(end.x - 1) < 0.001)
        #expect(abs(start.y - 0.5) < 0.001)
    }

    @Test func presetIdsAreUnique() {
        let ids = ChatTheme.presets.map(\.id)
        #expect(Set(ids).count == ids.count)
    }
}

@MainActor
@Suite("Закрепы, отложенные, папки, поиск")
struct NewFeaturesDecodingTests {
    @Test func decodesChatsWithFoldersAndPinned() throws {
        let json = """
        {"chats":[{"id":"dm:a:b","name":"alice","pinned":true},{"id":"grp:1","kind":"group","name":"Команда"}],
        "folders":[{"id":"f1","name":"Работа","emoji":"💼","chatIds":["grp:1"]}]}
        """
        let response = try JSONDecoder().decode(ChatsResponse.self, from: Data(json.utf8))
        #expect(response.chats[0].pinned)
        #expect(!response.chats[1].pinned) // старый сервер без поля — не закреплён
        #expect(response.folders?.first?.chatIds == ["grp:1"])
        #expect(response.folders?.first?.emoji == "💼")
    }

    @Test func decodesPinnedScheduledAndTranscript() throws {
        let json = """
        {"messages":[{"id":"m1","text":"","timestamp":1790000000000,"sender":"bob",
        "attachment":{"kind":"audio","name":"voice.m4a","url":"/x"},"transcript":"встречаемся в пять"}],
        "typing":[],"total":1,
        "pinned":[{"id":"m1","text":"Голосовое сообщение","sender":"bob","attachment":"audio","timestamp":1790000000000}],
        "scheduled":[{"id":"s1","text":"позже","sendAt":1790003600000,"attachment":null,"replyTo":null}]}
        """
        let response = try JSONDecoder().decode(MessagesResponse.self, from: Data(json.utf8))
        #expect(response.messages.first?.transcript == "встречаемся в пять")
        #expect(response.pinned?.first?.attachment == .audio)
        let scheduled = try #require(response.scheduled?.first)
        #expect(scheduled.date == Date(timeIntervalSince1970: 1_790_003_600))
    }

    @Test func oldServerResponseStillDecodes() throws {
        let json = """
        {"messages":[{"id":"m1","text":"hi","timestamp":1,"sender":"bob"}],"typing":[]}
        """
        let response = try JSONDecoder().decode(MessagesResponse.self, from: Data(json.utf8))
        #expect(response.pinned == nil)
        #expect(response.messages.first?.transcript == nil)
    }

    @Test func decodesSendResponseForScheduled() throws {
        let json = #"{"ok":true,"scheduledId":"s1","sendAt":1790003600000}"#
        let response = try JSONDecoder().decode(SendResponse.self, from: Data(json.utf8))
        #expect(response.id == nil)
        #expect(response.scheduledId == "s1")
    }

    @Test func decodesSearchHits() throws {
        let json = """
        {"results":[{"id":"m1","text":"…мир","sender":"bob","isOwn":false,"timestamp":1790000000000,"attachment":null,"fromEnd":12}]}
        """
        let response = try JSONDecoder().decode(SearchResponse.self, from: Data(json.utf8))
        #expect(response.results.first?.fromEnd == 12)
    }

    @Test func scheduleStampIsHuman() {
        let calendar = Calendar.current
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: .now)!
        let morning = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow)!
        #expect(Formatters.scheduleStamp(morning) == "завтра в 09:00")
    }

    @Test func widgetSnapshotRoundTrips() throws {
        let data = try JSONEncoder().encode(WidgetSnapshot.preview)
        let decoded = try JSONDecoder().decode(WidgetSnapshot.self, from: data)
        #expect(decoded == WidgetSnapshot.preview)
    }
}

@Suite("Несколько аккаунтов")
struct SavedAccountTests {
    @Test func displayNameFallsBackToUsername() {
        let named = SavedAccount(token: "t1", username: "alice", fullName: "Алиса", style: .empty)
        let plain = SavedAccount(token: "t2", username: "bob", fullName: nil, style: .empty)
        let fresh = SavedAccount(token: "t3", username: "", fullName: nil, style: .empty)
        #expect(named.displayName == "Алиса")
        #expect(plain.displayName == "bob")
        #expect(fresh.displayName == "Новый аккаунт")
        #expect(SavedAccount.limit == 2)
    }

    @Test func codableRoundTrip() throws {
        let account = SavedAccount(token: "t1", username: "alice", fullName: nil, style: AvatarStyle(avatar: nil, emoji: "🦊", color: nil, gradient: 2))
        let decoded = try JSONDecoder().decode(SavedAccount.self, from: JSONEncoder().encode(account))
        #expect(decoded == account)
    }
}

@Suite("Устройства")
struct DeviceSessionTests {
    @Test func decodesSessions() throws {
        let json = """
        {"sessions":[{"id":"a1","device":"iPhone 16 Pro","system":"iOS 26.1","app":"Kilin 1.0 (1)",
        "ip":"1.2.3.4","createdAt":1790000000000,"lastActiveAt":1790000100000,"current":true},
        {"id":"b2","device":null,"system":null,"app":null,"ip":null,
        "createdAt":1790000000000,"lastActiveAt":1790000000000,"current":false}],"canTerminate":false}
        """
        let response = try JSONDecoder().decode(DeviceSessionsResponse.self, from: Data(json.utf8))
        #expect(response.sessions.count == 2)
        #expect(!response.canTerminate)
        #expect(response.sessions[0].subtitle == "Kilin 1.0 (1) · iOS 26.1")
        #expect(response.sessions[1].title == "Неизвестное устройство")
        #expect(response.sessions[1].subtitle.isEmpty)
    }

    @Test func deviceHeadersAreASCII() {
        for value in [DeviceInfo.model, DeviceInfo.system, DeviceInfo.app] {
            #expect(value.allSatisfy(\.isASCII))
        }
    }
}

@MainActor
@Suite("Движение чата")
struct ChatMotionTests {
    @Test func scrollDurationGrowsWithDistanceAndIsCapped() {
        let near = ChatMotion.scrollDuration(distance: 0)
        let mid = ChatMotion.scrollDuration(distance: 1500)
        let far = ChatMotion.scrollDuration(distance: 1_000_000)
        #expect(near >= 0.3)
        #expect(near < mid)
        #expect(mid < far)
        #expect(far <= 0.8)
        #expect(ChatMotion.scrollDuration(distance: -50) == near) // отрицательное — как ноль
    }

    @Test func rubberBandFollowsFingerUntilThreshold() {
        #expect(ChatMotion.rubberBand(pull: 0, threshold: 56, limit: 28) == 0)
        #expect(ChatMotion.rubberBand(pull: -10, threshold: 56, limit: 28) == 0)
        #expect(ChatMotion.rubberBand(pull: 30, threshold: 56, limit: 28) == 30)
        #expect(ChatMotion.rubberBand(pull: 56, threshold: 56, limit: 28) == 56)
    }

    @Test func rubberBandStiffensBeyondThresholdAndNeverExceedsCeiling() {
        var previous: CGFloat = 56
        for pull in stride(from: 60 as CGFloat, through: 600, by: 20) {
            let value = ChatMotion.rubberBand(pull: pull, threshold: 56, limit: 28)
            #expect(value > previous)          // всегда движется вслед за пальцем
            #expect(value < 56 + 28)           // но не дальше потолка
            #expect(value - previous < 20)     // и тянется туже пальца
            previous = value
        }
    }

    @Test func hysteresisBandIsNotEmpty() {
        #expect(ChatMotion.nearBottom < ChatMotion.farFromBottom)
    }
}
