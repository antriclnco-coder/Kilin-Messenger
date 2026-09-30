import Testing
import Foundation
@testable import Kilin

@Suite("Боты и длинные сообщения")
struct BotTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    @Test func limitsMatchServer() {
        // Как MAX_MESSAGE_LENGTH, MAX_CHANNEL_POST_LENGTH и MAX_ASSISTANT_PROMPT_LENGTH на сервере.
        #expect(Palette.maxMessageLength == 4096)
        #expect(Palette.maxChannelPostLength == 10000)
        #expect(KilinAssistant.maxPromptLength == 8000)
    }

    @Test func decodesBotMessageWithButtons() throws {
        let json = """
        {"id":"m1","text":"Выберите","timestamp":1790000000000,"sender":"tender_bot","isOwn":false,
         "senderIsBot":true,
         "buttons":[[{"text":"Да","data":"yes"},{"text":"Сайт","url":"https://example.com"}],[{"text":"Нет","data":"no"}]]}
        """
        let message = try decode(Message.self, json)
        #expect(message.senderIsBot == true)
        #expect(message.buttons?.count == 2)
        #expect(message.buttons?.first?.first?.data == "yes")
        #expect(message.buttons?.first?.last?.link?.host == "example.com")
        #expect(message.buttons?.first?.first?.link == nil)
    }

    @Test func messageWithoutBotFieldsStillDecodes() throws {
        let message = try decode(Message.self, #"{"id":"m2","text":"привет","timestamp":1,"sender":"anna","isOwn":true}"#)
        #expect(message.senderIsBot == nil)
        #expect(message.buttons == nil)
    }

    @Test func emptyOrBrokenButtonsAreIgnored() throws {
        #expect(try decode(Message.self, #"{"id":"m3","buttons":[]}"#).buttons == nil)
        #expect(try decode(Message.self, #"{"id":"m4","buttons":"нет"}"#).buttons == nil)
    }

    @Test func onlyWebLinksOpenFromButtons() {
        #expect(MessageButton(text: "x", data: nil, url: "https://kilin.app").link != nil)
        #expect(MessageButton(text: "x", data: nil, url: "javascript:alert(1)").link == nil)
        #expect(MessageButton(text: "x", data: nil, url: "tel:+79161234567").link == nil)
    }

    @Test func chatSummaryKnowsBots() throws {
        let bot = try decode(ChatSummary.self, #"{"id":"dm:a:b","kind":"dm","name":"tender_bot","isBot":true}"#)
        #expect(bot.isBot)
        #expect(bot.isBotChat)
        let human = try decode(ChatSummary.self, #"{"id":"dm:a:c","kind":"dm","name":"anna"}"#)
        #expect(!human.isBot)
        #expect(!human.isBotChat)
    }

    @Test func decodesBotInfoAndProfile() throws {
        let info = try decode(BotInfo.self, #"{"description":"Помогаю с закупками","commands":[{"command":"start","description":"Начать"}]}"#)
        #expect(info.description == "Помогаю с закупками")
        #expect(info.commands.first?.command == "start")
        #expect(try decode(BotInfo.self, "{}").commands.isEmpty)

        let profile = try decode(PublicProfile.self, #"{"username":"tender_bot","isBot":true,"bot":{"description":"d","commands":[]}}"#)
        #expect(profile.isBot)
        #expect(profile.bot?.description == "d")
        #expect(try !decode(PublicProfile.self, #"{"username":"anna"}"#).isBot)
    }

    @Test func decodesButtonAnswer() throws {
        let answer = try decode(ButtonPressResponse.self, #"{"ok":true,"answer":{"text":"Принято","alert":true,"url":null}}"#).answer
        #expect(answer?.text == "Принято")
        #expect(answer?.alert == true)
        #expect(try decode(ButtonPressResponse.self, #"{"ok":true,"answer":null}"#).answer == nil)
    }
}
