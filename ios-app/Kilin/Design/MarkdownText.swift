import SwiftUI
import UIKit

/// Текст сообщения в Markdown (GFM + переносы строк, как на сервере):
/// заголовки, списки и чек-листы, цитаты, блоки кода с кнопкой «Копировать»,
/// таблицы (прокручиваются вбок), разделители; внутри — жирный, курсив,
/// зачёркнутый, `код`, ссылки. Разбор блоков — `MarkdownParser`.
struct MarkdownText: View {
    var text: String
    var foreground: Color
    /// Цвет ссылок; совпадает с цветом текста — ссылки подчёркиваются.
    var linkTint: Color = .accentColor

    var body: some View {
        MarkdownBlocksView(
            blocks: MarkdownParser.parse(text),
            style: MarkdownStyle(foreground: foreground, linkTint: linkTint, underlineLinks: linkTint == foreground),
            depth: 0
        )
        // Без `.textSelection`: в пузыре долгое нажатие открывает меню
        // сообщения, а выделение текста перехватывало его через раз.
        // Скопировать текст — пункт «Копировать» в меню.
    }

    static func blocks(_ text: String) -> [MarkdownBlock] {
        MarkdownParser.parse(text)
    }

    static func attributed(_ text: String, underlineLinks: Bool = false, codeBackground: Color? = nil) -> AttributedString {
        MarkdownInline.attributed(text, underlineLinks: underlineLinks, codeBackground: codeBackground)
    }

    static func plain(_ text: String) -> String {
        MarkdownInline.plain(text)
    }
}

/// Строчная разметка и текст без разметки. Не `View` — не привязано
/// к главному потоку, этим пользуются и стиль блоков, и тесты.
enum MarkdownInline {
    /// Создавать детектор дорого — один на всё приложение.
    private static let linkDetector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)

    /// Строчная разметка. `underlineLinks` — для своих пузырей: там текст
    /// и ссылки одного (белого) цвета, без подчёркивания ссылку не отличить.
    /// `codeBackground` — подложка у `кода в строке`.
    private final class Box: @unchecked Sendable {
        let value: AttributedString
        init(_ value: AttributedString) { self.value = value }
    }

    /// Разбор строки и поиск ссылок — самое дорогое; кэшируем по тексту,
    /// а подчёркивание и подложку кода (зависят от пузыря) накладываем сверху.
    nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
        let cache = NSCache<NSString, Box>()
        cache.countLimit = 1000
        return cache
    }()

    static func attributed(_ text: String, underlineLinks: Bool = false, codeBackground: Color? = nil) -> AttributedString {
        var result: AttributedString
        if let hit = cache.object(forKey: text as NSString) {
            result = hit.value
        } else {
            result = parsed(text)
            cache.setObject(Box(result), forKey: text as NSString)
        }
        return decorated(result, underlineLinks: underlineLinks, codeBackground: codeBackground)
    }

    private static func parsed(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            allowsExtendedAttributes: true,
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        var result = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        // Голые ссылки без разметки тоже делаем кликабельными.
        let plain = String(result.characters)
        if let detector = linkDetector {
            let range = NSRange(plain.startIndex..., in: plain)
            for match in detector.matches(in: plain, range: range) {
                guard let url = match.url,
                      let swiftRange = Range(match.range, in: plain),
                      let lower = AttributedString.Index(swiftRange.lowerBound, within: result),
                      let upper = AttributedString.Index(swiftRange.upperBound, within: result)
                else { continue }
                if result[lower..<upper].link == nil {
                    result[lower..<upper].link = url
                }
            }
        }
        return result
    }

    private static func decorated(_ source: AttributedString, underlineLinks: Bool, codeBackground: Color?) -> AttributedString {
        var result = source
        // Сначала диапазоны, потом правка: не меняем строку, пока идём по ней.
        if underlineLinks {
            let linkRanges = result.runs.filter { $0.link != nil }.map(\.range)
            for range in linkRanges {
                result[range].underlineStyle = Text.LineStyle.single
            }
        }
        if let codeBackground {
            let codeRanges = result.runs
                .filter { $0.inlinePresentationIntent?.contains(.code) == true }
                .map(\.range)
            for range in codeRanges {
                result[range].backgroundColor = codeBackground
            }
        }
        return result
    }

    /// Текст без разметки в одну строку — для превью в списке чатов и цитат.
    static func plain(_ text: String) -> String {
        plainLines(MarkdownParser.parse(text))
            .joined(separator: " ")
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
    }

    private static func plainLines(_ blocks: [MarkdownBlock]) -> [String] {
        blocks.flatMap { block -> [String] in
            switch block {
            case .paragraph(let text), .heading(_, let text):
                return [String(attributed(text).characters)]
            case .code(_, let code, _):
                return [code]
            case .quote(let inner):
                return plainLines(inner)
            case .list(let list):
                return list.items.map { item in
                    let mark = item.checkbox.map { $0 ? "☑︎" : "☐" } ?? "•"
                    return ([mark] + plainLines(item.blocks)).joined(separator: " ")
                }
            case .table(let table):
                return ([table.header] + table.rows).map { row in
                    row.map { String(attributed($0).characters) }.joined(separator: " · ")
                }
            case .rule:
                return []
            }
        }
    }
}

struct MarkdownStyle {
    var foreground: Color
    var linkTint: Color
    var underlineLinks: Bool

    func inline(_ text: String) -> AttributedString {
        MarkdownInline.attributed(text, underlineLinks: underlineLinks, codeBackground: foreground.opacity(0.12))
    }
}

/// Колонка блоков. Вложенные списки и цитаты рисуются ею же с `depth + 1`.
struct MarkdownBlocksView: View {
    var blocks: [MarkdownBlock]
    var style: MarkdownStyle
    var depth: Int
    var spacing: CGFloat = 8

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                MarkdownBlockView(block: block, style: style, depth: depth)
            }
        }
    }
}

private struct MarkdownBlockView: View {
    var block: MarkdownBlock
    var style: MarkdownStyle
    var depth: Int

    var body: some View {
        switch block {
        case .paragraph(let text):
            inlineText(text)
        case .heading(let level, let text):
            inlineText(text)
                .font(Self.headingFont(level))
                .accessibilityAddTraits(.isHeader)
                .padding(.top, level <= 3 && depth == 0 ? 2 : 0)
        case .code(let language, let code, _):
            MarkdownCodeBlock(language: language, code: code, foreground: style.foreground)
        case .quote(let inner):
            MarkdownBlocksView(blocks: inner, style: style, depth: depth + 1, spacing: 6)
                .opacity(0.85)
                .padding(.leading, 11)
                .background(alignment: .leading) {
                    Capsule()
                        .fill(style.foreground.opacity(0.35))
                        .frame(width: 3)
                }
        case .list(let list):
            MarkdownListView(list: list, style: style, depth: depth)
        case .table(let table):
            MarkdownTableView(table: table, style: style)
        case .rule:
            Rectangle()
                .fill(style.foreground.opacity(0.2))
                .frame(height: 1)
                .padding(.vertical, 2)
                .accessibilityHidden(true)
        }
    }

    private func inlineText(_ text: String) -> some View {
        Text(style.inline(text))
            .foregroundStyle(style.foreground)
            .tint(style.linkTint)
            .fixedSize(horizontal: false, vertical: true)
    }

    private static func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: .title2.weight(.bold)
        case 2: .title3.weight(.bold)
        case 3: .headline
        default: .subheadline.weight(.semibold)
        }
    }
}

private struct MarkdownListView: View {
    var list: MarkdownList
    var style: MarkdownStyle
    var depth: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(list.items.enumerated()), id: \.offset) { index, item in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    marker(index: index, item: item)
                    MarkdownBlocksView(blocks: item.blocks, style: style, depth: depth + 1, spacing: 4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    @ViewBuilder
    private func marker(index: Int, item: MarkdownListItem) -> some View {
        if let checked = item.checkbox {
            Text(Image(systemName: checked ? "checkmark.square.fill" : "square"))
                .foregroundStyle(checked ? style.linkTint : style.foreground.opacity(0.6))
                .accessibilityLabel(checked ? "Выполнено" : "Не выполнено")
        } else if list.ordered {
            Text("\(list.start + index).")
                .monospacedDigit()
                .foregroundStyle(style.foreground.opacity(0.75))
                .frame(minWidth: 20, alignment: .trailing)
        } else {
            Text(depth % 2 == 0 ? "•" : "◦")
                .foregroundStyle(style.foreground.opacity(0.75))
                .frame(minWidth: 10)
                .accessibilityHidden(true)
        }
    }
}

/// Блок кода: подпись языка, «Копировать», длинные строки прокручиваются вбок.
private struct MarkdownCodeBlock: View {
    var language: String?
    var code: String
    var foreground: Color

    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(language.map { $0.isEmpty ? "код" : $0 } ?? "код")
                    .lineLimit(1)
                Spacer(minLength: 8)
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                } label: {
                    Label(copied ? "Скопировано" : "Копировать", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .labelStyle(.titleAndIcon)
                        .contentTransition(.symbolEffect(.replace))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(copied ? "Код скопирован" : "Скопировать код")
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(foreground.opacity(0.7))
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(foreground.opacity(0.06))

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code.isEmpty ? " " : code)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(foreground)
                    .fixedSize()
                    .padding(10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(foreground.opacity(0.08))
        .clipShape(.rect(cornerRadius: 10, style: .continuous))
        .sensoryFeedback(.success, trigger: copied) { _, new in new }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(1.5))
            copied = false
        }
    }
}

/// Таблица GFM: сетка с рамкой, широкая — прокручивается вбок.
private struct MarkdownTableView: View {
    var table: MarkdownTable
    var style: MarkdownStyle

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(table.header.indices, id: \.self) { column in
                        cell(table.header[column], column: column, header: true)
                    }
                }
                ForEach(table.rows.indices, id: \.self) { row in
                    Rectangle()
                        .fill(style.foreground.opacity(0.15))
                        .frame(height: 1)
                        .gridCellUnsizedAxes(.horizontal)
                    GridRow {
                        ForEach(table.rows[row].indices, id: \.self) { column in
                            cell(table.rows[row][column], column: column, header: false)
                        }
                    }
                }
            }
            .overlay {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(style.foreground.opacity(0.18), lineWidth: 1)
            }
            .clipShape(.rect(cornerRadius: 8, style: .continuous))
        }
    }

    private func cell(_ text: String, column: Int, header: Bool) -> some View {
        let alignment = table.alignments.indices.contains(column) ? table.alignments[column] : .leading
        return Text(style.inline(text))
            .font(header ? .subheadline.weight(.semibold) : .subheadline)
            .foregroundStyle(style.foreground)
            .tint(style.linkTint)
            .multilineTextAlignment(Self.textAlignment(alignment))
            .frame(maxWidth: 220, alignment: Self.frameAlignment(alignment))
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: Self.frameAlignment(alignment))
            .background(header ? style.foreground.opacity(0.08) : .clear)
            .gridColumnAlignment(Self.columnAlignment(alignment))
    }

    private static func textAlignment(_ alignment: MarkdownTable.ColumnAlignment) -> TextAlignment {
        switch alignment {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    private static func frameAlignment(_ alignment: MarkdownTable.ColumnAlignment) -> Alignment {
        switch alignment {
        case .leading: .topLeading
        case .center: .top
        case .trailing: .topTrailing
        }
    }

    private static func columnAlignment(_ alignment: MarkdownTable.ColumnAlignment) -> HorizontalAlignment {
        switch alignment {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }
}
