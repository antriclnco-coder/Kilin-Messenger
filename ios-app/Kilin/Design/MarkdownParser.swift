import Foundation

/// Блок Markdown-разметки. Строчная разметка (жирный, ссылки, `код`) остаётся
/// в тексте блоков — её разбирает `MarkdownText.attributed`.
enum MarkdownBlock: Hashable, Sendable {
    case paragraph(String)
    case heading(level: Int, text: String)
    /// `closed == false` — блок ещё пишется (ответ Kilin приходит потоком).
    case code(language: String?, code: String, closed: Bool)
    case quote([MarkdownBlock])
    case list(MarkdownList)
    case table(MarkdownTable)
    case rule
}

struct MarkdownList: Hashable, Sendable {
    var ordered: Bool
    var start: Int
    var items: [MarkdownListItem]
}

struct MarkdownListItem: Hashable, Sendable {
    /// nil — обычный пункт, true/false — чек-лист «- [x]» / «- [ ]».
    var checkbox: Bool?
    var blocks: [MarkdownBlock]
}

struct MarkdownTable: Hashable, Sendable {
    enum ColumnAlignment: Hashable, Sendable { case leading, center, trailing }

    var header: [String]
    var alignments: [ColumnAlignment]
    var rows: [[String]]
}

/// Разбор Markdown по блокам — CommonMark + таблицы и чек-листы GFM, в том
/// объёме, в каком их пишут люди и нейросеть. Незакрытые конструкции
/// (ответ ещё печатается) не ломают разбор: незакрытый ``` — код до конца.
enum MarkdownParser {
    /// Разобранные тексты: строка ленты, снова появившаяся при прокрутке,
    /// не разбирает сообщение заново. NSCache потокобезопасен.
    private final class Box: @unchecked Sendable {
        let blocks: [MarkdownBlock]
        init(_ blocks: [MarkdownBlock]) { self.blocks = blocks }
    }

    nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
        let cache = NSCache<NSString, Box>()
        cache.countLimit = 500
        return cache
    }()

    static func parse(_ text: String) -> [MarkdownBlock] {
        let key = text as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let blocks = parseUncached(text)
        cache.setObject(Box(blocks), forKey: key)
        return blocks
    }

    private static func parseUncached(_ text: String) -> [MarkdownBlock] {
        let normalized = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\t", with: "    ")
        return parse(lines: normalized.components(separatedBy: "\n"), depth: 0)
    }

    /// Глубже — уже не разбираем (защита от «> > > > …»).
    private static let maxDepth = 8

    private static func parse(lines: [String], depth: Int) -> [MarkdownBlock] {
        guard depth <= maxDepth else {
            let text = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? [] : [.paragraph(text)]
        }

        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []
        func flushParagraph() {
            guard !paragraph.isEmpty else { return }
            blocks.append(.paragraph(paragraph.joined(separator: "\n")))
            paragraph = []
        }

        var i = 0
        while i < lines.count {
            let line = lines[i]

            if isBlank(line) {
                flushParagraph()
                i += 1
                continue
            }

            if let open = fence(line) {
                flushParagraph()
                var code: [String] = []
                var closed = false
                i += 1
                while i < lines.count {
                    if let close = fence(lines[i]), close.char == open.char, close.length >= open.length, close.info.isEmpty {
                        closed = true
                        i += 1
                        break
                    }
                    code.append(dropSpaces(lines[i], open.indent))
                    i += 1
                }
                let language = open.info.split(separator: " ").first.map(String.init)
                blocks.append(.code(language: language, code: code.joined(separator: "\n"), closed: closed))
                continue
            }

            if let title = heading(line) {
                flushParagraph()
                blocks.append(.heading(level: title.level, text: title.text))
                i += 1
                continue
            }

            // «Заголовок\n===» — заголовок первого уровня из абзаца.
            if !paragraph.isEmpty, isSetextH1(line) {
                let text = paragraph.joined(separator: " ")
                paragraph = []
                blocks.append(.heading(level: 1, text: text))
                i += 1
                continue
            }

            if isRule(line) {
                flushParagraph()
                blocks.append(.rule)
                i += 1
                continue
            }

            if quoteContent(line) != nil {
                flushParagraph()
                var inner: [String] = []
                while i < lines.count {
                    if let content = quoteContent(lines[i]) {
                        inner.append(content)
                    } else if !isBlank(lines[i]), let last = inner.last, !isBlank(last), !startsBlock(lines[i]) {
                        // Ленивое продолжение: строка абзаца цитаты без «>».
                        inner.append(lines[i])
                    } else {
                        break
                    }
                    i += 1
                }
                blocks.append(.quote(parse(lines: inner, depth: depth + 1)))
                continue
            }

            if let marker = listMarker(line), paragraph.isEmpty || canInterruptParagraph(marker) {
                flushParagraph()
                let (list, next) = parseList(lines, from: i, first: marker, depth: depth)
                blocks.append(.list(list))
                i = next
                continue
            }

            if i + 1 < lines.count, line.contains("|"), let alignments = delimiterRow(lines[i + 1]) {
                let header = cells(line)
                if header.count == alignments.count {
                    flushParagraph()
                    var rows: [[String]] = []
                    i += 2
                    while i < lines.count, !isBlank(lines[i]), lines[i].contains("|"), fence(lines[i]) == nil {
                        rows.append(fit(cells(lines[i]), to: header.count))
                        i += 1
                    }
                    blocks.append(.table(MarkdownTable(header: header, alignments: alignments, rows: rows)))
                    continue
                }
            }

            paragraph.append(line.trimmingCharacters(in: .whitespaces))
            i += 1
        }
        flushParagraph()
        return blocks
    }

    // MARK: Списки

    private struct ListMarker {
        var ordered: Bool
        var number: Int
        /// «-», «*», «+» у маркированных; «.» или «)» у нумерованных.
        var symbol: Character
        var indent: Int
        var contentIndent: Int
        var content: String
    }

    private static func listMarker(_ line: String) -> ListMarker? {
        let indent = leadingSpaces(line)
        guard indent <= 3 else { return nil }
        let rest = line.dropFirst(indent)
        guard let first = rest.first else { return nil }

        let ordered: Bool
        let number: Int
        let symbol: Character
        let markerLength: Int
        if first == "-" || first == "*" || first == "+" {
            ordered = false
            number = 1
            symbol = first
            markerLength = 1
        } else if first.isASCII, first.isNumber {
            let digits = rest.prefix { $0.isASCII && $0.isNumber }
            guard digits.count <= 9 else { return nil }
            guard let delimiter = rest.dropFirst(digits.count).first, delimiter == "." || delimiter == ")" else { return nil }
            ordered = true
            number = Int(digits) ?? 1
            symbol = delimiter
            markerLength = digits.count + 1
        } else {
            return nil
        }

        let afterMarker = rest.dropFirst(markerLength)
        if afterMarker.isEmpty {
            return ListMarker(ordered: ordered, number: number, symbol: symbol, indent: indent, contentIndent: indent + markerLength + 1, content: "")
        }
        guard afterMarker.first == " " else { return nil }
        let spaces = afterMarker.prefix { $0 == " " }.count
        let content = afterMarker.dropFirst(spaces)
        // Больше четырёх пробелов после маркера — отступ считается от одного.
        let padding = spaces > 4 || content.isEmpty ? 1 : spaces
        return ListMarker(
            ordered: ordered, number: number, symbol: symbol, indent: indent,
            contentIndent: indent + markerLength + padding,
            content: String(content)
        )
    }

    /// Список прерывает абзац, только если это явно список: «-» или «1.».
    private static func canInterruptParagraph(_ marker: ListMarker) -> Bool {
        !marker.content.isEmpty && (!marker.ordered || marker.number == 1)
    }

    private static func sameList(_ a: ListMarker, _ b: ListMarker) -> Bool {
        // Разные «-»/«*» в одном списке — частая небрежность, не делим его на части.
        a.ordered == b.ordered && (!a.ordered || a.symbol == b.symbol)
    }

    private static func parseList(_ lines: [String], from start: Int, first: ListMarker, depth: Int) -> (MarkdownList, Int) {
        var items: [MarkdownListItem] = []
        var marker = first
        var i = start

        while true {
            var itemLines = [marker.content]
            var afterBlank = false
            i += 1
            while i < lines.count {
                let line = lines[i]
                if isBlank(line) {
                    itemLines.append("")
                    afterBlank = true
                    i += 1
                    continue
                }
                let indent = leadingSpaces(line)
                if indent >= marker.contentIndent {
                    itemLines.append(dropSpaces(line, marker.contentIndent))
                } else if let next = listMarker(line), sameList(next, first), next.indent <= marker.indent {
                    break // следующий пункт этого же списка
                } else if indent > marker.indent, listMarker(line) != nil {
                    // Вложенный список с отступом меньше положенного («1. …» и «  - …»).
                    itemLines.append(dropSpaces(line, indent))
                } else if !afterBlank, !startsBlock(line) {
                    itemLines.append(line.trimmingCharacters(in: .whitespaces))
                } else {
                    break
                }
                afterBlank = false
                i += 1
            }
            while let last = itemLines.last, isBlank(last) { itemLines.removeLast() }
            items.append(listItem(itemLines, depth: depth))

            guard i < lines.count, let next = listMarker(lines[i]), sameList(next, first), next.indent <= marker.indent else { break }
            marker = next
        }
        return (MarkdownList(ordered: first.ordered, start: first.number, items: items), i)
    }

    private static func listItem(_ lines: [String], depth: Int) -> MarkdownListItem {
        var lines = lines
        var checkbox: Bool?
        if let first = lines.first {
            for (prefix, checked) in [("[ ] ", false), ("[x] ", true), ("[X] ", true)] where first.hasPrefix(prefix) {
                checkbox = checked
                lines[0] = String(first.dropFirst(prefix.count))
                break
            }
            if checkbox == nil, first == "[ ]" || first == "[x]" || first == "[X]" {
                checkbox = first != "[ ]"
                lines[0] = ""
            }
        }
        return MarkdownListItem(checkbox: checkbox, blocks: parse(lines: lines, depth: depth + 1))
    }

    // MARK: Таблицы

    private static func cells(_ line: String) -> [String] {
        var row = line.trimmingCharacters(in: .whitespaces)
        if row.hasPrefix("|") { row.removeFirst() }
        if row.hasSuffix("|"), !row.hasSuffix("\\|") { row.removeLast() }

        var result: [String] = []
        var current = ""
        var inCode = false
        var escaped = false
        for character in row {
            if escaped {
                current.append(character)
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if character == "`" {
                inCode.toggle()
                current.append(character)
            } else if character == "|", !inCode {
                result.append(current.trimmingCharacters(in: .whitespaces))
                current = ""
            } else {
                current.append(character)
            }
        }
        if escaped { current.append("\\") }
        result.append(current.trimmingCharacters(in: .whitespaces))
        return result
    }

    private static func delimiterRow(_ line: String) -> [MarkdownTable.ColumnAlignment]? {
        guard line.contains("-"), leadingSpaces(line) <= 3 else { return nil }
        let parts = cells(line)
        guard !parts.isEmpty, parts.count > 1 || line.contains("|") else { return nil }
        var alignments: [MarkdownTable.ColumnAlignment] = []
        for part in parts {
            guard !part.isEmpty, part.allSatisfy({ $0 == "-" || $0 == ":" }), part.contains("-") else { return nil }
            let body = part.dropFirst(part.hasPrefix(":") ? 1 : 0).dropLast(part.hasSuffix(":") && part.count > 1 ? 1 : 0)
            guard !body.contains(":") else { return nil }
            switch (part.hasPrefix(":"), part.hasSuffix(":") && part.count > 1) {
            case (true, true): alignments.append(.center)
            case (false, true): alignments.append(.trailing)
            default: alignments.append(.leading)
            }
        }
        return alignments
    }

    private static func fit(_ row: [String], to count: Int) -> [String] {
        if row.count >= count { return Array(row.prefix(count)) }
        return row + Array(repeating: "", count: count - row.count)
    }

    // MARK: Мелочи

    private struct Fence {
        var char: Character
        var length: Int
        var indent: Int
        var info: String
    }

    private static func fence(_ line: String) -> Fence? {
        let indent = leadingSpaces(line)
        guard indent <= 3 else { return nil }
        let rest = line.dropFirst(indent)
        guard let first = rest.first, first == "`" || first == "~" else { return nil }
        let length = rest.prefix { $0 == first }.count
        guard length >= 3 else { return nil }
        let info = rest.dropFirst(length).trimmingCharacters(in: .whitespaces)
        if first == "`", info.contains("`") { return nil }
        return Fence(char: first, length: length, indent: indent, info: info)
    }

    private static func heading(_ line: String) -> (level: Int, text: String)? {
        let indent = leadingSpaces(line)
        guard indent <= 3 else { return nil }
        let rest = line.dropFirst(indent)
        let level = rest.prefix { $0 == "#" }.count
        guard (1...6).contains(level) else { return nil }
        let after = rest.dropFirst(level)
        guard after.isEmpty || after.first == " " else { return nil }
        var text = after.trimmingCharacters(in: .whitespaces)
        // Закрывающие «###» — только отделённые пробелом (иначе «C#» потерял бы решётку).
        if text.allSatisfy({ $0 == "#" }) {
            text = ""
        } else if let range = text.range(of: #"\s+#+$"#, options: .regularExpression) {
            text.removeSubrange(range)
        }
        return (level, text)
    }

    private static func isRule(_ line: String) -> Bool {
        guard leadingSpaces(line) <= 3 else { return false }
        let marks = line.filter { $0 != " " }
        guard marks.count >= 3, let first = marks.first, first == "-" || first == "*" || first == "_" else { return false }
        return marks.allSatisfy { $0 == first }
    }

    private static func isSetextH1(_ line: String) -> Bool {
        guard leadingSpaces(line) <= 3 else { return false }
        let marks = line.trimmingCharacters(in: .whitespaces)
        return !marks.isEmpty && marks.allSatisfy { $0 == "=" }
    }

    private static func quoteContent(_ line: String) -> String? {
        let indent = leadingSpaces(line)
        guard indent <= 3 else { return nil }
        let rest = line.dropFirst(indent)
        guard rest.first == ">" else { return nil }
        let content = rest.dropFirst()
        return String(content.first == " " ? content.dropFirst() : content)
    }

    /// Строка начинает новый блок — значит, это не продолжение абзаца.
    private static func startsBlock(_ line: String) -> Bool {
        if fence(line) != nil || heading(line) != nil || isRule(line) || quoteContent(line) != nil { return true }
        if let marker = listMarker(line), canInterruptParagraph(marker) { return true }
        return false
    }

    private static func isBlank(_ line: String) -> Bool {
        line.allSatisfy { $0 == " " }
    }

    private static func leadingSpaces(_ line: String) -> Int {
        line.prefix { $0 == " " }.count
    }

    private static func dropSpaces(_ line: String, _ count: Int) -> String {
        String(line.dropFirst(min(count, leadingSpaces(line))))
    }
}
