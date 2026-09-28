import UIKit

/// «Формат» в системном меню выделения поля ввода (как в Telegram):
/// жирный, курсив, зачёркнутый, моноширинный, спойлер. Разметка — обычный
/// Markdown, который уже рисует `MarkdownText`; спойлер — `||текст||`.
///
/// У SwiftUI `TextField` нет API для меню выделения, поэтому, когда поле
/// получает фокус, мы находим его `UITextView` (первый ответчик) и ставим
/// прокси-делегата: он отвечает на `textView(_:editMenuForTextIn:suggestedActions:)`
/// (iOS 16+), а всё остальное пересылает делегату SwiftUI. Не нашли поле
/// или SwiftUI сменил делегата — меню просто без «Формата».
@MainActor
enum ComposerFormatMenu {
    private static var proxyKey: UInt8 = 0

    enum Style: CaseIterable {
        case bold, italic, strikethrough, code, spoiler

        var title: String {
            switch self {
            case .bold: "Жирный"
            case .italic: "Курсив"
            case .strikethrough: "Зачёркнутый"
            case .code: "Моноширинный"
            case .spoiler: "Спойлер"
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

    /// Подключить меню к полю, которое сейчас в фокусе. Вызывать после
    /// получения фокуса: повторный вызов ничего не меняет.
    static func attachToFocusedField() {
        guard let textView = FirstResponder.current() as? UITextView,
              let original = textView.delegate,
              !(original is FormatMenuDelegateProxy)
        else { return }
        let proxy = FormatMenuDelegateProxy(original: original)
        // Делегат у UITextView — weak: прокси живёт, пока живёт поле.
        objc_setAssociatedObject(textView, &proxyKey, proxy, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        textView.delegate = proxy
    }

    static func menu(for textView: UITextView, range: NSRange) -> UIMenu {
        UIMenu(title: "Формат", image: UIImage(systemName: "textformat"), children: Style.allCases.map { style in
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
        // SwiftUI узнаёт о правке из делегата: зовём явно, повтор не вредит.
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

/// Прокси-делегат поля ввода: добавляет «Формат», остальное — делегату SwiftUI.
private final class FormatMenuDelegateProxy: NSObject, UITextViewDelegate {
    weak var original: (any UITextViewDelegate)?

    init(original: any UITextViewDelegate) {
        self.original = original
    }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || (original?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        if let original, original.responds(to: aSelector) { return original }
        return super.forwardingTarget(for: aSelector)
    }

    func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
        let base = original?.textView?(textView, editMenuForTextIn: range, suggestedActions: suggestedActions)
        guard range.length > 0 else { return base }
        let children = base?.children ?? suggestedActions
        return UIMenu(children: children + [ComposerFormatMenu.menu(for: textView, range: range)])
    }
}

/// Текущий первый ответчик: действие без адресата уходит ему.
@MainActor
private enum FirstResponder {
    static weak var found: UIResponder?

    static func current() -> UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(UIResponder.kilinCaptureFirstResponder), to: nil, from: nil, for: nil)
        return found
    }
}

extension UIResponder {
    @objc fileprivate func kilinCaptureFirstResponder() {
        FirstResponder.found = self
    }
}
