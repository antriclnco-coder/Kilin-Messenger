import SwiftUI

/// Аватарка: фото → эмодзи на фоне → инициалы на фоне.
struct AvatarView: View {
    var name: String
    var style: AvatarStyle
    var size: CGFloat = 44
    var online: Bool = false
    var verified: Bool = false
    /// ИИ-ассистент Kilin: свой рисованный аватар вместо фото и эмодзи.
    var assistant: Bool = false

    @Environment(\.displayScale) private var displayScale

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Group {
                if assistant {
                    KilinAvatarFace(size: size)
                } else {
                    content
                }
            }
            .frame(width: size, height: size)
            .clipShape(Circle())
            .accessibilityHidden(true)

            if online {
                Circle()
                    .fill(.green)
                    .frame(width: size * 0.26, height: size * 0.26)
                    .overlay(Circle().stroke(Color(.systemBackground), lineWidth: max(1.5, size * 0.04)))
                    .offset(x: size * 0.02, y: size * 0.02)
                    .accessibilityLabel("В сети")
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if let dataURL = style.avatar, let image = DataURL.image(dataURL, maxPixelSize: size * displayScale) {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
        } else {
            ZStack {
                background
                if let emoji = style.emoji {
                    Text(emoji)
                        .font(.system(size: size * 0.52))
                } else {
                    Text(initials)
                        .font(.system(size: size * 0.38, weight: .semibold, design: .rounded))
                        .foregroundStyle(.white)
                }
            }
        }
    }

    @ViewBuilder
    private var background: some View {
        if let fill = Palette.background(for: style) {
            Circle().fill(fill)
        } else if style.emoji != nil {
            Circle().fill(Color(.tertiarySystemFill))
        } else {
            Circle().fill(Palette.fallbackColor(for: name).gradient)
        }
    }

    private var initials: String {
        let clean = name.replacingOccurrences(of: "@", with: "")
        let parts = clean.split(whereSeparator: { $0 == " " || $0 == "_" })
        let letters = parts.prefix(2).compactMap(\.first)
        let result = String(letters).uppercased()
        return result.isEmpty ? "?" : result
    }
}

/// Аватар Kilin: градиент иконки приложения и «искры».
/// Размер задаёт сам: `Circle` без рамки занимает всё предложенное место,
/// и в приветствии пустого чата круг растягивался на всю ширину экрана.
struct KilinAvatarFace: View {
    var size: CGFloat

    var body: some View {
        ZStack {
            Circle().fill(
                LinearGradient(
                    colors: [Color(uiColor: KilinAssistant.avatarColors.top), Color(uiColor: KilinAssistant.avatarColors.bottom)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            Image(systemName: "sparkles")
                .font(.system(size: size * 0.44, weight: .semibold))
                .foregroundStyle(.white)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Галочка подтверждённого аккаунта у имени Kilin.
struct VerifiedBadge: View {
    var body: some View {
        Image(systemName: "checkmark.seal.fill")
            .symbolRenderingMode(.palette)
            .foregroundStyle(.white, .blue)
            .imageScale(.small)
            .accessibilityLabel("Официальный аккаунт")
    }
}

/// Аватар чата по его сводке (с учётом «Избранного» и Kilin).
struct ChatAvatar: View {
    var chat: ChatSummary
    var size: CGFloat = 52

    var body: some View {
        if chat.isSaved {
            AvatarView(
                name: L("Избранное"),
                style: AvatarStyle(emoji: Palette.savedEmoji, gradient: Palette.savedGradient),
                size: size
            )
        } else {
            AvatarView(
                name: chat.displayName,
                style: chat.style,
                size: size,
                online: chat.kind == .dm && chat.online && !chat.isAssistant,
                assistant: chat.isAssistant
            )
        }
    }
}
