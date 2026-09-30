import SwiftUI
import UIKit

/// Текст сообщения в Markdown (GFM + переносы строк, как на сервере):
/// заголовки, списки и чек-листы, цитаты, блоки кода с кнопкой «Копировать»,
/// таблицы (прокручиваются вбок), разделители; внутри — жирный, курсив,
/// зачёркнутый, `код`, ссылки, ||спойлер|| (скрыт, пока не нажмёшь).
/// Разбор блоков — `MarkdownParser`.
struct MarkdownText: View {
    var text: String
    var foreground: Color
    /// Цвет ссылок; совпадает с цветом текста — ссылки подчёркиваются.
    var linkTint: Color = .accentColor

    /// Спойлеры сообщения открыты (нажали на любой из них).
    @State private var spoilersRevealed = false
    /// Есть обработчик — «/команды» в тексте становятся ссылками (чат с ботом).
    @Environment(\.onCommandTap) private var onCommandTap

    var body: some View {
        MarkdownBlocksView(
            blocks: MarkdownParser.parse(text),
            style: MarkdownStyle(
                foreground: foreground,
                linkTint: linkTint,
                underlineLinks: linkTint == foreground,
                revealSpoilers: spoilersRevealed,
                commandLinks: onCommandTap != nil
            ),
            depth: 0
        )
        // Спойлер — ссылка со своей схемой: нажатие открывает его, а не браузер.
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == MarkdownInline.commandScheme {
                onCommandTap?(url.lastPathComponent)
                return .handled
            }
            guard url.scheme == MarkdownInline.spoilerScheme else { return .systemAction }
            withAnimation(.easeOut(duration: 0.2)) { spoilersRevealed = true }
            return .handled
        })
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

/// Нажатие на «/команду» в тексте сообщения: приходит имя без «/» (`start` или `start@bot`).
/// nil — команды остаются обычным текстом (все чаты, кроме чата с ботом).
/// Обработчик передаёт строка ленты, а не экран целиком: замыкание не сравнивается,
/// и значение из общего окружения перерисовывало бы каждый текст.
private struct CommandTapKey: EnvironmentKey {
    static var defaultValue: ((String) -> Void)? { nil }
}

extension EnvironmentValues {
    var onCommandTap: ((String) -> Void)? {
        get { self[CommandTapKey.self] }
        set { self[CommandTapKey.self] = newValue }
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

    /// Схема ссылок, которыми помечены спойлеры `||текст||`.
    static let spoilerScheme = "kilin-spoiler"
    /// Схема ссылок, которыми помечены «/команды»: `kilin-command://run/<имя>`.
    static let commandScheme = "kilin-command"
    /// Чем закрыт спойлер, пока его не открыли.
    static let spoilerMask: Character = "░"

    static func attributed(
        _ text: String,
        underlineLinks: Bool = false,
        codeBackground: Color? = nil,
        revealSpoilers: Bool = false,
        commandLinks: Bool = false
    ) -> AttributedString {
        var result: AttributedString
        if let hit = cache.object(forKey: text as NSString) {
            result = hit.value
        } else {
            result = parsed(text)
            cache.setObject(Box(result), forKey: text as NSString)
        }
        return decorated(
            result,
            underlineLinks: underlineLinks,
            codeBackground: codeBackground,
            revealSpoilers: revealSpoilers,
            commandLinks: commandLinks
        )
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
        markCommands(&result)
        markSpoilers(&result)
        return result
    }

    /// `/start`, `/help@my_bot`: не после буквы, цифры, «/», «@», «.», «:» (так не задеть
    /// «и/или», «12/05» и адреса), с буквы, до 32 знаков.
    private static let commandPattern = try? NSRegularExpression(
        pattern: #"(?<![\w/@.:#\\])/[A-Za-z][A-Za-z0-9_]{0,31}(?:@[A-Za-z][A-Za-z0-9_]{2,31})?(?![\w/])"#
    )

    /// «/команда» → ссылка `kilin-command://run/команда`. Ссылки и `код` не трогаем.
    /// Без обработчика в окружении ссылка снимается в `decorated`.
    private static func markCommands(_ result: inout AttributedString) {
        let plain = String(result.characters)
        guard plain.contains("/"), let pattern = commandPattern else { return }
        for match in pattern.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
            guard let swiftRange = Range(match.range, in: plain),
                  let lower = AttributedString.Index(swiftRange.lowerBound, within: result),
                  let upper = AttributedString.Index(swiftRange.upperBound, within: result),
                  let url = URL(string: "\(commandScheme)://run/\(plain[swiftRange].dropFirst())")
            else { continue }
            let slice = result[lower..<upper]
            if slice.runs.contains(where: { $0.link != nil || $0.inlinePresentationIntent?.contains(.code) == true }) {
                continue
            }
            result[lower..<upper].link = url
        }
    }

    private static let spoilerPattern = try? NSRegularExpression(pattern: #"\|\|(?=\S)([^\n]+?)\|\|"#)

    /// `||текст||` → текст со ссылкой `kilin-spoiler://<n>`, без черточек.
    /// Внутри `кода` черточки остаются как есть.
    private static func markSpoilers(_ result: inout AttributedString) {
        let plain = String(result.characters)
        guard plain.contains("||"), let pattern = spoilerPattern else { return }
        let matches = pattern.matches(in: plain, range: NSRange(plain.startIndex..., in: plain))
        // С конца: правка хвоста не сдвигает начала ещё не обработанных.
        for (number, match) in matches.enumerated().reversed() {
            guard let whole = Range(match.range, in: plain),
                  let inner = Range(match.range(at: 1), in: plain),
                  let url = URL(string: "\(spoilerScheme)://\(number)")
            else { continue }
            let start = plain.distance(from: plain.startIndex, to: whole.lowerBound)
            let innerLength = plain.distance(from: inner.lowerBound, to: inner.upperBound)
            let chars = result.characters
            let open = chars.index(result.startIndex, offsetBy: start)
            let innerStart = chars.index(open, offsetBy: 2)
            let innerEnd = chars.index(innerStart, offsetBy: innerLength)
            let close = chars.index(innerEnd, offsetBy: 2)
            if result[innerStart..<innerEnd].runs.contains(where: { $0.inlinePresentationIntent?.contains(.code) == true }) {
                continue
            }
            result[innerStart..<innerEnd].link = url
            result.removeSubrange(innerEnd..<close)
            result.removeSubrange(open..<result.characters.index(open, offsetBy: 2))
        }
    }

    private static func decorated(
        _ source: AttributedString,
        underlineLinks: Bool,
        codeBackground: Color?,
        revealSpoilers: Bool,
        commandLinks: Bool
    ) -> AttributedString {
        var result = source
        if !commandLinks {
            let commandRanges = result.runs
                .filter { $0.link?.scheme == commandScheme }
                .map(\.range)
            for range in commandRanges {
                result[range].link = nil
            }
        }
        hideSpoilers(&result, reveal: revealSpoilers)
        // Сначала диапазоны, потом правка: не меняем строку, пока идём по ней.
        if underlineLinks {
            let linkRanges = result.runs
                .filter { $0.link != nil && $0.link?.scheme != spoilerScheme }
                .map(\.range)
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

    /// Закрытый спойлер — полоса `░` той же длины (до 40), нажатие откроет;
    /// открытый — обычный текст на лёгкой подложке, уже не ссылка.
    private static func hideSpoilers(_ result: inout AttributedString, reveal: Bool) {
        let chars = result.characters
        let spans: [(start: Int, length: Int, url: URL)] = result.runs.compactMap { run in
            guard let url = run.link, url.scheme == spoilerScheme else { return nil }
            return (
                chars.distance(from: result.startIndex, to: run.range.lowerBound),
                chars.distance(from: run.range.lowerBound, to: run.range.upperBound),
                url
            )
        }
        for span in spans.reversed() {
            let lower = result.characters.index(result.startIndex, offsetBy: span.start)
            let upper = result.characters.index(lower, offsetBy: span.length)
            if reveal {
                result[lower..<upper].link = nil
                result[lower..<upper].backgroundColor = Color.gray.opacity(0.18)
            } else {
                var mask = AttributedString(String(repeating: spoilerMask, count: min(span.length, 40)))
                mask.link = span.url
                result.replaceSubrange(lower..<upper, with: mask)
            }
        }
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
    var revealSpoilers = false
    var commandLinks = false

    func inline(_ text: String) -> AttributedString {
        MarkdownInline.attributed(
            text,
            underlineLinks: underlineLinks,
            codeBackground: foreground.opacity(0.12),
            revealSpoilers: revealSpoilers,
            commandLinks: commandLinks
        )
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
                .accessibilityLabel(checked ? L("Выполнено") : L("Не выполнено"))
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
                Text(language.map { $0.isEmpty ? L("код") : $0 } ?? L("код"))
                    .lineLimit(1)
                Spacer(minLength: 8)
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                } label: {
                    Label(copied ? L("Скопировано") : L("Копировать"), systemImage: copied ? "checkmark" : "doc.on.doc")
                        .labelStyle(.titleAndIcon)
                        .contentTransition(.symbolEffect(.replace))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(copied ? L("Код скопирован") : L("Скопировать код"))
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
