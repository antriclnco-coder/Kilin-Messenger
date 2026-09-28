import SwiftUI

/// Серые силуэты строк, пока список чатов грузится впервые (кэша ещё нет).
/// Та же сетка, что у `ChatRow`, — строки встают на место без скачка.
struct ChatListSkeleton: View {
    var compact = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dimmed = false

    /// Разная длина имени и превью — чтобы не выглядело штампом.
    private static let nameWidths: [CGFloat] = [120, 90, 150, 105, 135, 80, 140, 110, 95]
    private static let previewInsets: [CGFloat] = [40, 90, 20, 70, 110, 50, 30, 80, 60]

    var body: some View {
        let avatar = compact ? ChatRow.compactAvatarSize : ChatRow.avatarSize
        let padding: CGFloat = compact ? 8 : 10
        VStack(spacing: 0) {
            ForEach(Self.nameWidths.indices, id: \.self) { index in
                HStack(spacing: ChatRow.spacing) {
                    Circle()
                        .frame(width: avatar, height: avatar)
                    VStack(alignment: .leading, spacing: 9) {
                        HStack {
                            bar(width: Self.nameWidths[index], height: 13)
                            Spacer(minLength: 8)
                            bar(width: 34, height: 10)
                        }
                        bar(height: 10)
                            .padding(.trailing, Self.previewInsets[index])
                        if !compact {
                            bar(height: 10)
                                .padding(.trailing, Self.previewInsets[index] + 60)
                        }
                    }
                }
                .padding(.vertical, padding)
                .frame(minHeight: avatar + padding * 2)
            }
        }
        .padding(.horizontal, ChatRow.inset)
        .foregroundStyle(Color.primary.opacity(0.08))
        .opacity(dimmed ? 0.45 : 1)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .clipped()
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dimmed = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Загрузка чатов")
    }

    private func bar(width: CGFloat? = nil, height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: height / 2, style: .continuous)
            .frame(width: width, height: height)
            .frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
    }
}
