import Testing
@testable import Kilin

@MainActor
@Suite("Разбор Markdown")
struct MarkdownParserTests {
    @Test func headingsAndParagraphs() {
        let blocks = MarkdownParser.parse("## Итог\nстрока 1\nстрока 2\n\n#### Мелкий ##\nC# #")
        #expect(blocks == [
            .heading(level: 2, text: "Итог"),
            .paragraph("строка 1\nстрока 2"),
            .heading(level: 4, text: "Мелкий"),
            .paragraph("C# #"),
        ])
    }

    @Test func hashWithoutSpaceIsText() {
        #expect(MarkdownParser.parse("#хэштег") == [.paragraph("#хэштег")])
    }

    @Test func unclosedFenceIsCodeToTheEnd() {
        // Ответ Kilin ещё печатается — блок кода не закрыт.
        let blocks = MarkdownParser.parse("Вот:\n```python\nprint(1)\nx = 2")
        #expect(blocks == [.paragraph("Вот:"), .code(language: "python", code: "print(1)\nx = 2", closed: false)])
    }

    @Test func nestedListsAndTasks() {
        let text = """
        1. Первое
        2. Второе
           - вложенное
           - ещё
        - [ ] сделать
        - [x] готово
        """
        let blocks = MarkdownParser.parse(text)
        #expect(blocks.count == 2)
        guard case .list(let ordered) = blocks[0] else { Issue.record("ожидался список"); return }
        #expect(ordered.ordered && ordered.start == 1 && ordered.items.count == 2)
        guard case .list(let nested) = ordered.items[1].blocks.last else { Issue.record("ожидался вложенный список"); return }
        #expect(nested.items.count == 2 && !nested.ordered)
        guard case .list(let tasks) = blocks[1] else { Issue.record("ожидался чек-лист"); return }
        #expect(tasks.items.map(\.checkbox) == [false, true])
        #expect(tasks.items[0].blocks == [.paragraph("сделать")])
    }

    @Test func nestedBulletsWithTwoSpaces() {
        let blocks = MarkdownParser.parse("- a\n  - b\n- c")
        guard case .list(let list) = blocks.first else { Issue.record("ожидался список"); return }
        #expect(list.items.count == 2)
        #expect(list.items[0].blocks.count == 2)
    }

    @Test func orderedListNeedsOneToInterruptParagraph() {
        #expect(MarkdownParser.parse("В 2024 году\n5. не список").count == 1)
        #expect(MarkdownParser.parse("3.14 — это пи") == [.paragraph("3.14 — это пи")])
    }

    @Test func table() {
        let blocks = MarkdownParser.parse("| Имя | Цена |\n|:---|---:|\n| Чай | 100 |\n| Кофе |")
        #expect(blocks == [.table(MarkdownTable(
            header: ["Имя", "Цена"],
            alignments: [.leading, .trailing],
            rows: [["Чай", "100"], ["Кофе", ""]]
        ))])
    }

    @Test func pipeInsideCodeIsNotACell() {
        let blocks = MarkdownParser.parse("| a | b |\n|---|---|\n| `x|y` | z |")
        guard case .table(let table) = blocks.first else { Issue.record("ожидалась таблица"); return }
        #expect(table.rows == [["`x|y`", "z"]])
    }

    @Test func quoteRuleAndLazyLines() {
        let blocks = MarkdownParser.parse("> цитата\nпродолжение\n\n---\n***")
        #expect(blocks == [.quote([.paragraph("цитата\nпродолжение")]), .rule, .rule])
    }

    @Test func emphasisIsNotAList() {
        #expect(MarkdownParser.parse("**Жирный** текст\n*курсив*") == [.paragraph("**Жирный** текст\n*курсив*")])
    }

    @Test func plainPreviewDropsMarkup() {
        let plain = MarkdownInline.plain("## Итог\n**Жирный** и `код`\n- пункт")
        #expect(plain == "Итог Жирный и код • пункт")
    }

    @Test func spoilerIsHiddenUntilRevealed() {
        #expect(MarkdownInline.plain("Ответ: ||42|| и всё") == "Ответ: ░░ и всё")
        let revealed = MarkdownInline.attributed("Ответ: ||42||", revealSpoilers: true)
        #expect(String(revealed.characters) == "Ответ: 42")
        #expect(revealed.runs.allSatisfy { $0.link == nil })
    }

    @Test func spoilerMarksStayInCodeAndEmptyPairs() {
        #expect(MarkdownInline.plain("`a||b||c`") == "a||b||c")
        #expect(MarkdownInline.plain("или || или") == "или || или")
    }

    @Test func commandsBecomeLinksOnlyWhenEnabled() {
        let text = "Команды: /start и /help@tender_bot, а не и/или, 12/05 или https://a.b/c"
        let links = MarkdownInline.attributed(text, commandLinks: true).runs.compactMap(\.link)
        #expect(links.filter { $0.scheme == MarkdownInline.commandScheme }.map(\.lastPathComponent) == ["start", "help@tender_bot"])
        #expect(MarkdownInline.attributed(text).runs.compactMap(\.link).allSatisfy { $0.scheme != MarkdownInline.commandScheme })
    }

    @Test func commandsStayPlainInCode() {
        let links = MarkdownInline.attributed("`/start` и [/help](https://a.b)", commandLinks: true).runs.compactMap(\.link)
        #expect(links.allSatisfy { $0.scheme != MarkdownInline.commandScheme })
    }

    @Test func formatMenuWrapsAndUnwraps() {
        #expect(ComposerFormatMenu.wrapped("слово", marker: "**") == "**слово**")
        #expect(ComposerFormatMenu.wrapped(" слово ", marker: "||") == " ||слово|| ")
        #expect(ComposerFormatMenu.wrapped("**слово**", marker: "**") == "слово")
        #expect(ComposerFormatMenu.wrapped("   ", marker: "_") == "   ")
    }
}
