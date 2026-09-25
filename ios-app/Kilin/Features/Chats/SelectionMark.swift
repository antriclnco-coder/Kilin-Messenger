import SwiftUI

/// Кружок выбора слева от чата в режиме «Изменить».
struct SelectionMark: View {
    var selected: Bool
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 24

    var body: some View {
        Image(systemName: selected ? "checkmark.circle.fill" : "circle")
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
            .symbolEffect(.bounce, value: selected)
            .accessibilityHidden(true)
    }
}
