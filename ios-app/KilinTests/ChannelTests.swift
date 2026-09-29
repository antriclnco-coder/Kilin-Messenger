import Testing
import Foundation
@testable import Kilin

@Suite("Каналы")
@MainActor
struct ChannelTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    @Test func decodesChannelInChatList() throws {
        let json = """
        {"id":"chn:1","kind":"channel","name":"Новости","membersCount":120,
         "channel":{"username":"news_kilin","role":"admin","canPost":true,
                    "rights":{"post":true,"edit":true,"delete":false,"invite":true,"manage":false},
                    "protectedContent":true}}
        """
        let chat = try decode(ChatSummary.self, json)
        #expect(chat.kind == .channel && chat.isChannel)
        #expect(chat.channel?.username == "news_kilin")
        #expect(chat.channel?.role == .admin)
        #expect(chat.canPost)
        #expect(chat.channel?.rights.edit == true && chat.channel?.rights.delete == false)
        #expect(chat.channel?.protectedContent == true)
    }

    @Test func subscriberCannotPostAndOldChatsCan() throws {
        let subscriber = try decode(ChatSummary.self, #"{"id":"chn:2","kind":"channel","channel":{"role":"subscriber","canPost":false}}"#)
        #expect(!subscriber.canPost)
        // Канал без сведений о правах (старый ответ) — писать нельзя, безопаснее.
        let bare = try decode(ChatSummary.self, #"{"id":"chn:3","kind":"channel"}"#)
        #expect(!bare.canPost)
        // Обычные чаты по-прежнему пишущие, «Системные уведомления» — нет.
        #expect(try decode(ChatSummary.self, #"{"id":"dm:a:b"}"#).canPost)
        #expect(try decode(ChatSummary.self, #"{"id":"sys:1","kind":"system"}"#).canPost == false)
    }

    @Test func unknownRoleFallsBackToSubscriber() throws {
        let info = try decode(ChannelInfo.self, #"{"role":"король","rights":{"post":true}}"#)
        #expect(info.role == .subscriber)
        #expect(!info.isAdmin && !info.isOwner)
        #expect(info.rights.post && !info.rights.manage)
        #expect(info.description.isEmpty && !info.signatures && !info.protectedContent)
    }

    @Test func decodesPostFieldsSoftly() throws {
        let post = try decode(Message.self, #"{"id":"m1","text":"Пост","sender":"Новости","views":1200,"signature":"ivan"}"#)
        #expect(post.views == 1200)
        #expect(post.signature == "ivan")
        let plain = try decode(Message.self, #"{"id":"m2","text":"Привет"}"#)
        #expect(plain.views == nil && plain.signature == nil)
    }

    @Test func postRightsFollowChannelRights() throws {
        let brief = try decode(ChannelBrief.self, #"{"role":"admin","canPost":true,"rights":{"post":true},"protectedContent":false}"#)
        let rights = ChannelPostRights(brief)
        let mine = try decode(Message.self, #"{"id":"m1","isOwn":true}"#)
        let others = try decode(Message.self, #"{"id":"m2","isOwn":false}"#)
        // Только право публикации: свои посты правит и удаляет, чужие — нет.
        #expect(rights.canEdit(mine) && rights.canDelete(mine))
        #expect(!rights.canEdit(others) && !rights.canDelete(others))
        #expect(rights.forward)
        let moderator = ChannelPostRights(try decode(ChannelBrief.self, #"{"role":"admin","rights":{"edit":true,"delete":true},"protectedContent":true}"#))
        #expect(moderator.canEdit(others) && moderator.canDelete(others))
        #expect(!moderator.forward)
    }

    @Test func rightsBodyMatchesServerNames() {
        let body = ChannelRights.standard.body
        #expect(Set(body.keys) == ["post", "edit", "delete", "invite", "manage"])
        #expect(body["post"] == true && body["manage"] == false)
        #expect(ChannelRights().isEmpty && !ChannelRights.all.isEmpty)
    }

    @Test func decodesInviteAndCardSoftly() throws {
        let channelInvite = try decode(InvitePreview.self, #"{"kind":"channel","description":"О нас","code":"abc12345","chatId":"chn:1","title":"Канал","membersCount":5,"isMember":false}"#)
        #expect(channelInvite.isChannel && channelInvite.description == "О нас")
        // Старый сервер вида не присылает — это группа.
        let groupInvite = try decode(InvitePreview.self, #"{"code":"abc12345","chatId":"grp:1","title":"Группа","membersCount":3,"isMember":true}"#)
        #expect(!groupInvite.isChannel)
        let card = try decode(ChannelCard.self, #"{"chatId":"chn:1","username":"news_kilin"}"#)
        #expect(card.title == "Канал" && card.subscribers == 0 && !card.isMember)
    }

    @Test func validatesPublicNames() {
        #expect(ChannelName.isValid("news_kilin"))
        #expect(ChannelName.isValid("A1234"))
        #expect(!ChannelName.isValid("abcd"))
        #expect(!ChannelName.isValid("1news"))
        #expect(!ChannelName.isValid("news-kilin"))
        #expect(!ChannelName.isValid("новости"))
        #expect(!ChannelName.isValid(String(repeating: "a", count: 33)))
    }

    @Test func formatsCountsAndViews() {
        #expect(Formatters.subscribers(1) == "1 подписчик")
        #expect(Formatters.subscribers(3) == "3 подписчика")
        #expect(Formatters.subscribers(25) == "25 подписчиков")
        #expect(MessageRow.compact(999) == "999")
        #expect(MessageRow.compact(1200) == "1,2K")
        #expect(MessageRow.compact(2000) == "2K")
        #expect(MessageRow.compact(3_400_000) == "3,4M")
    }
}
