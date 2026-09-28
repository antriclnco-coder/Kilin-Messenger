import SwiftUI
import TipKit

/// Подсказки для новичков (TipKit): по одной над полем ввода, по порядку —
/// свайп для ответа, двойной тап, меню сообщения, форматирование.
/// Подсказка пропадает навсегда, когда её закрыли или сделали то, чему
/// она учит. Что уже показано, TipKit помнит сам.
enum ChatTips {
    /// Один раз при запуске приложения.
    static func configure() {
        try? Tips.configure([.displayFrequency(.immediate)])
    }

    static func swipeReplyUsed() {
        SwipeReplyTip().invalidate(reason: .actionPerformed)
    }

    static func doubleTapUsed() {
        DoubleTapReactionTip().invalidate(reason: .actionPerformed)
    }

    static func messageMenuUsed() {
        MessageMenuTip().invalidate(reason: .actionPerformed)
    }

    static func formattingUsed() {
        FormattingTip().invalidate(reason: .actionPerformed)
    }
}

struct SwipeReplyTip: Tip {
    var title: Text { Text("Ответ свайпом") }
    var message: Text? { Text("Потяните сообщение влево — и сразу отвечайте на него.") }
    var image: Image? { Image(systemName: "arrowshape.turn.up.left") }
}

struct DoubleTapReactionTip: Tip {
    var title: Text { Text("Двойной тап — ❤️") }
    var message: Text? { Text("Дважды коснитесь сообщения, чтобы поставить сердечко.") }
    var image: Image? { Image(systemName: "heart") }
}

struct MessageMenuTip: Tip {
    var title: Text { Text("Меню сообщения") }
    var message: Text? { Text("Удерживайте сообщение: реакции, пересылка, закрепление, изменение и удаление.") }
    var image: Image? { Image(systemName: "hand.tap") }
}

struct FormattingTip: Tip {
    var title: Text { Text("Форматирование") }
    var message: Text? { Text("Выделите текст в поле ввода и выберите «Формат»: жирный, курсив, код или спойлер.") }
    var image: Image? { Image(systemName: "textformat") }
}

/// Текущая подсказка над полем ввода. Пока все показаны — ничего не рисует.
struct ChatTipsBanner: View {
    @State private var tips = TipGroup(.ordered) {
        SwipeReplyTip()
        DoubleTapReactionTip()
        MessageMenuTip()
        FormattingTip()
    }

    var body: some View {
        if let tip = tips.currentTip {
            TipView(tip)
                .tipBackground(.regularMaterial)
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
        }
    }
}
