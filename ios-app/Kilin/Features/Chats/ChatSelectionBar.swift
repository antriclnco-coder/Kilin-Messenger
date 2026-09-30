import SwiftUI

/// Действия с выбранными чатами — стеклянная панель внизу вместо
/// таб-бара, пока список в режиме «Изменить» (как в Telegram).
struct ChatSelectionBar: View {
    var selected: [ChatSummary]
    var hasUnread: Bool
    var onRead: () -> Void
    var onMute: () -> Void
    var onPin: () -> Void

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 10) {
                action(readTitle, systemImage: "checkmark.message", action: onRead)
                    .disabled(!hasUnread)
                action(allMuted ? L("Со звуком") : L("Без звука"), systemImage: allMuted ? "bell" : "bell.slash", action: onMute)
                    .disabled(selected.isEmpty)
                action(allPinned ? L("Открепить") : L("Закрепить"), systemImage: allPinned ? "pin.slash" : "pin", action: onPin)
                    .disabled(selected.isEmpty)
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .animation(.snappy, value: selected.isEmpty)
    }

    /// Ничего не выбрано — «Прочитать все», как в Telegram.
    private var readTitle: String { selected.isEmpty ? L("Прочитать все") : L("Прочитать") }
    private var allMuted: Bool { !selected.isEmpty && selected.allSatisfy(\.muted) }
    private var allPinned: Bool { !selected.isEmpty && selected.allSatisfy(\.pinned) }

    private func action(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .labelStyle(.titleOnly)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
    }
}
