import SwiftUI

/// Крутилка → галочка или крестик; значки сменяют друг друга с «прыжком».
struct UsernameStatusIcon: View {
    var status: UsernameStatus

    var body: some View {
        ZStack {
            switch status {
            case .checking:
                ProgressView()
                    .transition(.scale.combined(with: .opacity))
            case .available, .taken:
                Image(systemName: status == .available ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .foregroundStyle(status == .available ? Color.primary : Color.secondary)
                    .contentTransition(.symbolEffect(.replace))
                    .symbolEffect(.bounce, value: status)
                    .transition(.scale.combined(with: .opacity))
            case .idle:
                EmptyView()
            }
        }
        .frame(width: 24, height: 24)
        .animation(.spring(duration: 0.4, bounce: 0.45), value: status)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }

    private var label: String {
        switch status {
        case .idle: ""
        case .checking: L("Проверяем логин")
        case .available: L("Логин свободен")
        case .taken(let reason): reason
        }
    }
}
