import SwiftUI

/// Красный счётчик на значке вкладки.
struct TabBadge: View {
    var count: Int

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.caption2.weight(.bold).monospacedDigit())
            .foregroundStyle(.white)
            .padding(.horizontal, 5)
            .frame(minWidth: 18, minHeight: 18)
            .background(Color.red, in: .capsule)
            .fixedSize()
            .accessibilityHidden(true)
    }
}
