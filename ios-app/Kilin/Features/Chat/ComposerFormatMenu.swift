import UIKit

/// «Формат» в системном меню выделения поля ввода (как в Telegram):
/// жирный, курсив, зачёркнутый, моноширинный, спойлер. Разметка — обычный
/// Markdown, который уже рисует `MarkdownText`; спойлер — `||текст||`.
/// Меню подключает делегат поля — `ComposerTextView.Coordinator`.
@MainActor
enum ComposerFormatMenu {
    enum Style: CaseIterable {
        case bold, italic, strikethrough, code, spoiler

        var title: String {
            switch self {
            case .bold: L("Жирный")
            case .italic: L("Курсив")
            case .strikethrough: L("Зачёркнутый")
            case .code: L("Моноширинный")
            case .spoiler: L("Спойлер")
            }
        }

        var systemImage: String {
            switch self {
            case .bold: "bold"
            case .italic: "italic"
            case .strikethrough: "strikethrough"
            case .code: "chevron.left.forwardslash.chevron.right"
            case .spoiler: "eye.slash"
            }
        }

        var marker: String {
            switch self {
            case .bold: "**"
            case .italic: "_"
            case .strikethrough: "~~"
            case .code: "`"
            case .spoiler: "||"
            }
        }
    }

    static func menu(for textView: UITextView, range: NSRange) -> UIMenu {
        UIMenu(title: L("Формат"), image: UIImage(systemName: "textformat"), children: Style.allCases.map { style in
            UIAction(title: style.title, image: UIImage(systemName: style.systemImage)) { [weak textView] _ in
                guard let textView else { return }
                apply(style, to: textView, range: range)
            }
        })
    }

    /// Обернуть выделение разметкой, а уже обёрнутое — развернуть.
    /// Пробелы по краям остаются снаружи: «**слово **» Markdown не поймёт.
    static func apply(_ style: Style, to textView: UITextView, range: NSRange) {
        guard let start = textView.position(from: textView.beginningOfDocument, offset: range.location),
              let end = textView.position(from: start, offset: range.length),
              let textRange = textView.textRange(from: start, to: end),
              let selected = textView.text(in: textRange)
        else { return }
        let replacement = wrapped(selected, marker: style.marker)
        guard replacement != selected else { return }
        textView.replace(textRange, withText: replacement)
        // Черновик в SwiftUI обновляет делегат; повторный вызов не вредит.
        textView.delegate?.textViewDidChange?(textView)
        ChatTips.formattingUsed()
    }

    /// Чистая функция для тестов: как изменится выделенный текст.
    nonisolated static func wrapped(_ selected: String, marker: String) -> String {
        let leading = String(selected.prefix { $0.isWhitespace })
        let rest = selected.dropFirst(leading.count)
        let trailing = String(rest.reversed().prefix { $0.isWhitespace }.reversed())
        let core = String(rest.dropLast(trailing.count))
        guard !core.isEmpty else { return selected }
        if core.count > marker.count * 2, core.hasPrefix(marker), core.hasSuffix(marker) {
            return leading + String(core.dropFirst(marker.count).dropLast(marker.count)) + trailing
        }
        return leading + marker + core + marker + trailing
    }
}
