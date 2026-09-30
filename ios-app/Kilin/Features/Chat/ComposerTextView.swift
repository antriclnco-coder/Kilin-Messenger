import SwiftUI
import UIKit

/// Поле ввода сообщения на `UITextView`. Вместо SwiftUI `TextField` —
/// чтобы добавить «Формат» в системное меню выделения: у `TextField` нет
/// API для этого меню, а у своего `UITextView` оно штатное —
/// `textView(_:editMenuForTextInRanges:suggestedActions:)` делегата.
///
/// Растёт от одной строки до `maxLines`, дальше прокручивается. Фокус —
/// через `isFocused` (двусторонне: поле само сообщает, когда его тронули).
struct ComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    var placeholder: String
    /// Цвет курсора и выделения — акцент темы (`.tint` SwiftUI сюда не доходит).
    var tint: Color
    var maxLines = 6

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.isScrollEnabled = false
        view.keyboardDismissMode = .none
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultHigh, for: .vertical)
        view.text = text
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        view.accessibilityLabel = placeholder
        view.tintColor = UIColor(tint)
        // Текст меняли снаружи (отправка, упоминание, быстрый ответ, правка):
        // переносим, но не посреди набора иероглифов/диктовки.
        if view.text != text, view.markedTextRange == nil {
            view.text = text
            let end = view.endOfDocument
            view.selectedTextRange = view.textRange(from: end, to: end)
        }
        // Фокус из SwiftUI → первый ответчик. После текущего прохода
        // обновления: менять ответчика прямо здесь UIKit не любит. Желание
        // читаем заново уже в блоке: за это время поля могли коснуться, и
        // устаревшее «false» тут же закрыло бы только что открытую клавиатуру.
        if isFocused != view.isFirstResponder {
            let coordinator = context.coordinator
            DispatchQueue.main.async { [weak view] in
                guard let view, view.window != nil else { return }
                let wantsFocus = coordinator.parent.isFocused
                guard wantsFocus != view.isFirstResponder else { return }
                if wantsFocus { view.becomeFirstResponder() } else { view.resignFirstResponder() }
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: UITextView, context: Context) -> CGSize? {
        // Без предложенной ширины (замер «идеального» размера) не отвечаем
        // нулём: иначе поле сжималось в полоску и в него было не попасть.
        // Всю ширину даёт `.frame(maxWidth: .infinity)` в ComposerView.
        var width = proposal.width ?? view.bounds.width
        if !width.isFinite || width <= 0 { width = 240 }
        let lineHeight = view.font?.lineHeight ?? UIFont.preferredFont(forTextStyle: .body).lineHeight
        let fitting = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let limit = ceil(lineHeight * CGFloat(maxLines))
        let scrolls = fitting > limit
        if view.isScrollEnabled != scrolls {
            view.isScrollEnabled = scrolls
        }
        return CGSize(width: width, height: max(ceil(lineHeight), min(fitting, limit)))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextView

        init(_ parent: ComposerTextView) {
            self.parent = parent
        }

        /// Высота поля на прошлом изменении: поле выросло или сжалось на строку —
        /// панель ввода и лента над ней меняются плавно, а не скачком.
        private var lastHeight: CGFloat = 0

        func textViewDidChange(_ textView: UITextView) {
            guard parent.text != textView.text else { return }
            let width = textView.bounds.width
            let height = width > 0
                ? textView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height.rounded()
                : lastHeight
            let resized = lastHeight > 0 && height != lastHeight
            lastHeight = height
            if resized {
                withAnimation(.smooth(duration: 0.25)) { parent.text = textView.text }
            } else {
                parent.text = textView.text
            }
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            if !parent.isFocused { parent.isFocused = true }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            if parent.isFocused { parent.isFocused = false }
        }

        /// «Формат» — только когда что-то выделено; без выделения меню системное.
        /// Вариант с несколькими диапазонами (iOS 26): однодиапазонный
        /// `editMenuForTextIn` в iOS 27 устарел. Формат — у первого диапазона.
        func textView(_ textView: UITextView, editMenuForTextInRanges ranges: [NSValue], suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let range = ranges.first?.rangeValue, range.length > 0 else { return nil }
            return UIMenu(children: suggestedActions + [ComposerFormatMenu.menu(for: textView, range: range)])
        }
    }
}
