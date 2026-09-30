import SwiftUI

/// Середина панели над чатами. Заголовка «Чаты» нет — вкладка и так
/// подписана; здесь только состояние: выбор чатов или нет связи.
struct ChatListStatus: View {
    /// nil — не в режиме выбора.
    var selectedCount: Int?
    var offline: Bool

    var body: some View {
        Group {
            if let count = selectedCount {
                Text(count == 0 ? L("Выберите чаты") : L("Выбрано: %@", "\(count)"))
                    .contentTransition(.numericText())
            } else if offline {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Соединение…")
                }
            } else {
                Color.clear
                    .frame(width: 1, height: 1)
                    .accessibilityHidden(true)
            }
        }
        .font(.headline)
        .animation(.snappy, value: selectedCount)
        .animation(.snappy, value: offline)
    }
}
