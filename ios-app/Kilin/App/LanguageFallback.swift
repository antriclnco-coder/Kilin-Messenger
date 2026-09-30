import SwiftUI

/// Для языков, которых в приложении нет, система выбрала бы русский (язык разработки).
/// Подставляем английский и в SwiftUI-литералы; для поддерживаемых языков ничего не меняется.
struct LanguageFallback: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        if let locale = Localization.fallbackLocale {
            content.environment(\.locale, locale)
        } else {
            content
        }
    }
}
