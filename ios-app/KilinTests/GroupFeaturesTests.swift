import Testing
import Foundation
@testable import Kilin

@Suite("Упоминания и «записывает…»")
@MainActor
struct GroupFeaturesTests {
    @Test func findsMentionBeingTyped() {
        #expect(ChatStore.mentionQuery(in: "@") == "")
        #expect(ChatStore.mentionQuery(in: "Привет, @Ann") == "ann")
        #expect(ChatStore.mentionQuery(in: "@ivan_petrov") == "ivan_petrov")
        // Уже вставленное упоминание с пробелом — подсказки не нужны.
        #expect(ChatStore.mentionQuery(in: "@ivan ") == nil)
        // Почта — не упоминание.
        #expect(ChatStore.mentionQuery(in: "mail@example") == nil)
        #expect(ChatStore.mentionQuery(in: "без собачки") == nil)
    }

    @Test func describesWhatSomeoneIsDoing() {
        let voice = [TypingActivity(username: "ann", kind: .voice)]
        let video = [TypingActivity(username: "ann", kind: .video)]
        #expect(Formatters.typing(["ann"], activity: voice, isGroup: false) == "записывает голосовое…")
        #expect(Formatters.typing(["ann"], activity: video, isGroup: true) == "ann записывает видео…")
        // Старый сервер без activity — прежнее «печатает…».
        #expect(Formatters.typing(["ann"], activity: [], isGroup: false) == "печатает…")
        #expect(Formatters.typing([], activity: [], isGroup: true) == nil)
    }

    @Test func decodesNewFieldsSoftly() throws {
        let json = Data(#"{"id":"grp:1","kind":"group","typingActivity":[{"username":"ann","kind":"dance"}],"mentions":2}"#.utf8)
        let chat = try JSONDecoder().decode(ChatSummary.self, from: json)
        #expect(chat.mentions == 2)
        #expect(chat.typingActivity.first?.kind == .text)
        let old = try JSONDecoder().decode(ChatSummary.self, from: Data(#"{"id":"dm:a:b"}"#.utf8))
        #expect(old.mentions == 0 && old.typingActivity.isEmpty)
    }
}
