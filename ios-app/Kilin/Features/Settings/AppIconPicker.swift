import SwiftUI
import UIKit

/// Иконка приложения на экране «Домой». Основная — `AppIcon`, остальные —
/// альтернативные наборы из `Assets.xcassets`, перечисленные в
/// `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES` (рисует `Tools/app-icons.py`).
enum AppIconChoice: CaseIterable, Identifiable {
    case black, white, system

    var id: Self { self }

    /// Имя для `setAlternateIconName`; `nil` — основная иконка.
    var alternateName: String? {
        switch self {
        case .black: nil
        case .white: "AppIconLight"
        case .system: "AppIconAuto"
        }
    }

    var title: String {
        switch self {
        case .black: L("Чёрная")
        case .white: L("Белая")
        case .system: L("Как в системе")
        }
    }

    init(alternateName: String?) {
        self = Self.allCases.first { $0.alternateName == alternateName } ?? .black
    }
}

/// Раздел «Иконка приложения» в «Оформлении». Где смена иконки не
/// поддерживается (Mac), раздела нет.
struct AppIconSection: View {
    @State private var current = AppIconChoice.black
    @State private var failure: String?

    var body: some View {
        if UIApplication.shared.supportsAlternateIcons {
            Section {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(AppIconChoice.allCases) { choice in
                        AppIconTile(choice: choice, selected: choice == current) { select(choice) }
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.vertical, 6)
            } header: {
                Text("Иконка приложения")
            } footer: {
                Text("«Как в системе» — белая в светлой теме iPhone и чёрная в тёмной.")
            }
            .onAppear { current = AppIconChoice(alternateName: UIApplication.shared.alternateIconName) }
            .alert(
                L("Не удалось сменить иконку"),
                isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
        }
    }

    private func select(_ choice: AppIconChoice) {
        guard choice != current else { return }
        let previous = current
        current = choice
        Task {
            do {
                try await UIApplication.shared.setAlternateIconName(choice.alternateName)
            } catch {
                current = previous
                failure = error.localizedDescription
            }
        }
    }
}

/// Плитка варианта: миниатюра иконки и подпись, выбранная — в рамке.
private struct AppIconTile: View {
    var choice: AppIconChoice
    var selected: Bool
    var onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            VStack(spacing: 6) {
                AppIconPreview(choice: choice)
                    .frame(width: 60, height: 60)
                    .clipShape(.rect(cornerRadius: 14, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
                    }
                    .padding(4)
                    .overlay {
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(.tint, lineWidth: 2.5)
                            .opacity(selected ? 1 : 0)
                    }

                Text(choice.title)
                    .font(.caption.weight(selected ? .semibold : .regular))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .foregroundStyle(.primary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("Иконка «%@»", "\(choice.title)"))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: selected) { _, new in new }
    }
}

/// Миниатюра иконки; «Как в системе» — наискосок пополам белая и чёрная.
private struct AppIconPreview: View {
    var choice: AppIconChoice

    var body: some View {
        switch choice {
        case .black:
            Image("icon-preview-dark").resizable()
        case .white:
            Image("icon-preview-light").resizable()
        case .system:
            Image("icon-preview-light").resizable()
                .overlay {
                    Image("icon-preview-dark").resizable()
                        .mask(LowerRightHalf())
                }
        }
    }
}

/// Нижний правый треугольник рамки.
private struct LowerRightHalf: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            path.closeSubpath()
        }
    }
}
