import SwiftUI

/// Строка чата. Сетка: аватар 56 pt (в компактном списке — 48), отступ
/// 14 pt, справа две строки — имя и время по одной базовой линии, превью
/// (до двух строк, в компактном — одна) и счётчик. Вместо системных линий —
/// тонкий разделитель от начала текста.
///
/// `Equatable`: список сравнивает строки и перерисовывает только те, что
/// изменились, а не все сразу от одного нового сообщения или «печатает…».
struct ChatRow: View, Equatable {
    var chat: ChatSummary
    /// Непустой черновик — показывается вместо последнего сообщения.
    var draft: String?
    var showsDivider = true
    var compact = false

    static let inset: CGFloat = 16
    static let avatarSize: CGFloat = 56
    static let compactAvatarSize: CGFloat = 48
    static let spacing: CGFloat = 14
    /// Настройка «Компактный список чатов» в «Оформлении».
    static let compactKey = "kilin.chatList.compact"

    @Environment(\.displayScale) private var displayScale

    nonisolated static func == (lhs: ChatRow, rhs: ChatRow) -> Bool {
        lhs.chat == rhs.chat && lhs.draft == rhs.draft && lhs.showsDivider == rhs.showsDivider && lhs.compact == rhs.compact
    }

    private var hasUnread: Bool { chat.unread > 0 }
    /// Непрочитанное в чате со звуком: акцент на аватарке и ярче превью.
    private var emphasized: Bool { hasUnread && !chat.muted }
    private var avatarSize: CGFloat { compact ? Self.compactAvatarSize : Self.avatarSize }
    private var verticalPadding: CGFloat { compact ? 8 : 10 }

    var body: some View {
        HStack(alignment: .center, spacing: Self.spacing) {
            ChatAvatar(chat: chat, size: avatarSize)
                .overlay {
                    if emphasized {
                        // Кольцо с зазором: рисуется внутри рамки, расширенной на 4 pt.
                        Circle()
                            .strokeBorder(.tint, lineWidth: 2)
                            .padding(-4)
                            .accessibilityHidden(true)
                    }
                }

            VStack(alignment: .leading, spacing: compact ? 2 : 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    title
                        .layoutPriority(1)

                    Spacer(minLength: 8)

                    if let last = chat.lastMessage {
                        HStack(spacing: 3) {
                            if last.isOwn {
                                ReadTicks(read: last.read)
                                    .foregroundStyle(last.read ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                            }
                            Text(Formatters.listStamp(Date(timeIntervalSince1970: last.timestamp / 1000)))
                                .font(.footnote.monospacedDigit())
                                .foregroundStyle(emphasized ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                        }
                        .fixedSize()
                    }
                }

                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    preview
                        .font(.subheadline)
                        .foregroundStyle(emphasized ? AnyShapeStyle(.primary.opacity(0.8)) : AnyShapeStyle(.secondary))
                        .lineLimit(compact ? 1 : 2)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                    if chat.mentions > 0 {
                        MentionBadge()
                    }
                    if hasUnread {
                        UnreadBadge(count: chat.unread, muted: chat.muted)
                    }
                }
            }
        }
        .padding(.vertical, verticalPadding)
        .frame(minHeight: avatarSize + verticalPadding * 2)
        .overlay(alignment: .bottom) {
            if showsDivider {
                Rectangle()
                    .fill(Color(.separator))
                    .frame(height: 1 / displayScale)
                    .padding(.leading, avatarSize + Self.spacing)
                    .padding(.trailing, -Self.inset)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    /// Имя и значки. Чат без звука — имя чуть приглушено.
    private var title: some View {
        HStack(spacing: 4) {
            if chat.isChannel {
                Image(systemName: "megaphone.fill")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Канал")
            }
            Text(chat.displayName)
                .font(.body.weight(.semibold))
                .foregroundStyle(chat.muted ? AnyShapeStyle(.primary.opacity(0.7)) : AnyShapeStyle(.primary))
                .lineLimit(1)
            if chat.isAssistant || chat.isSystem { VerifiedBadge() }
            if chat.isBotChat { BotTag() }
            if chat.stranger { StrangerTag() }
            if chat.muted {
                Image(systemName: "bell.slash.fill")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .accessibilityLabel("Без звука")
            }
            if chat.pinned {
                Image(systemName: "pin.fill")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .rotationEffect(.degrees(45))
                    .accessibilityLabel("Закреплён")
            }
        }
    }

    @ViewBuilder
    private var preview: some View {
        if let typing = Formatters.typing(chat.typing, activity: chat.typingActivity, isGroup: chat.kind == .group) {
            TypingLabel(text: typing)
        } else if let draft, !chat.isSystem {
            // Как в Telegram: недописанное видно прямо в списке.
            let label = Text("Черновик: ").foregroundStyle(.red)
            Text("\(label)\(ChatPreviewText.singleLine(draft))")
        } else if let last = chat.lastMessage {
            // Один Text, чтобы перенос на вторую строку шёл сплошным потоком.
            let author = last.isOwn && chat.kind != .saved
                ? Text("Вы: ").foregroundStyle(.primary.opacity(0.75))
                : Text("")
            let icon = last.attachment.map { Text("\(Image(systemName: $0.symbol)) ") } ?? Text("")
            // Ответы Kilin — в Markdown: в превью без звёздочек и решёток.
            let summary = last.text.isEmpty
                ? (last.attachment?.label ?? "")
                : (chat.isAssistant ? ChatPreviewText.plainMarkdown(last.text) : last.text)
            Text("\(author)\(icon)\(summary)")
        } else if chat.isSaved {
            Text("Заметки и пересланное — только для вас")
        } else if chat.stranger {
            Text("Новый собеседник")
        } else {
            Text("Нет сообщений")
        }
    }
}

/// Тексты превью, которые дорого считать на каждую перерисовку.
enum ChatPreviewText {
    /// Разбор Markdown ответа Kilin — один раз на текст.
    private static let markdownCache: NSCache<NSString, NSString> = {
        let cache = NSCache<NSString, NSString>()
        cache.countLimit = 64
        return cache
    }()

    static func plainMarkdown(_ text: String) -> String {
        let source = String(text.prefix(600))
        let key = source as NSString
        if let cached = markdownCache.object(forKey: key) { return cached as String }
        let plain = MarkdownInline.plain(source)
        markdownCache.setObject(plain as NSString, forKey: key)
        return plain
    }

    /// Черновик в одну строку: переносы — пробелами.
    static func singleLine(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).joined(separator: " ")
    }
}

/// Фон строки: закреплённые чаты чуть темнее остальных, открытый справа
/// (iPad, Mac) — подсвечен акцентом.
struct ChatRowBackground: View {
    var pinned: Bool
    var highlighted: Bool

    var body: some View {
        ZStack {
            if pinned {
                Color.primary.opacity(0.04)
            }
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(TintShapeStyle.tint.opacity(highlighted ? 0.16 : 0))
                .padding(.horizontal, 6)
        }
    }
}

/// Кнопка-строка (левая колонка, режим «Изменить»): при нажатии строка
/// подсвечивается, как ячейка списка.
struct ChatRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Color.primary.opacity(configuration.isPressed ? 0.08 : 0))
                    .padding(.horizontal, -10)
            }
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

/// Метка «незнакомый» у имени: написал человек, с которым вы раньше
/// не общались (как в веб-версии).
struct StrangerTag: View {
    var body: some View {
        Text("незнакомый")
            .font(.caption2.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(Color.primary.opacity(0.07), in: .capsule)
            .fixedSize()
    }
}

/// Счётчик непрочитанных: круг для одной цифры, капсула для больших чисел.
struct UnreadBadge: View {
    var count: Int
    var muted: Bool
    @ScaledMetric(relativeTo: .caption) private var height: CGFloat = 22

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.caption.weight(.bold).monospacedDigit())
            .foregroundStyle(muted ? Color.primary : Color.white)
            .padding(.horizontal, 6)
            .frame(minWidth: height, minHeight: height)
            .background(muted ? AnyShapeStyle(Color(.tertiarySystemFill)) : AnyShapeStyle(.tint), in: .capsule)
            .contentTransition(.numericText(value: Double(count)))
            .fixedSize()
            .accessibilityLabel(L("%@ непрочитанных", "\(count)"))
    }
}

/// Значок «@»: в группе есть непрочитанное упоминание вас (даже если
/// чат без звука — упоминание всё равно важно).
struct MentionBadge: View {
    @ScaledMetric(relativeTo: .caption) private var size: CGFloat = 22

    var body: some View {
        Text("@")
            .font(.caption.weight(.bold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(.tint, in: .circle)
            .fixedSize()
            .accessibilityLabel("Вас упомянули")
    }
}

/// «печатает…» с анимированными точками.
struct TypingLabel: View {
    var text: String

    var body: some View {
        HStack(spacing: 5) {
            TypingDots()
            Text(text)
        }
        .foregroundStyle(.tint)
    }
}

struct TypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 0.25, paused: reduceMotion)) { context in
            let step = Int(context.date.timeIntervalSinceReferenceDate * 4) % 3
            HStack(spacing: 2) {
                ForEach(0..<3, id: \.self) { index in
                    Circle()
                        .frame(width: 4, height: 4)
                        .opacity(reduceMotion || index == step ? 1 : 0.35)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// Галочки статуса — те же контуры, что в веб-версии (viewBox 18×12):
/// одна — доставлено, вторая дорисовывается — прочитано.
struct ReadTicks: View {
    var read: Bool
    @ScaledMetric(relativeTo: .caption2) private var height: CGFloat = 11

    var body: some View {
        TicksShape(read: read)
            .stroke(style: StrokeStyle(lineWidth: 1.6 * height / 12, lineCap: .round, lineJoin: .round))
            .frame(width: height * 18 / 12, height: height)
            .animation(.easeOut(duration: 0.26), value: read)
            .accessibilityElement()
            .accessibilityLabel(read ? L("Прочитано") : L("Доставлено"))
    }
}

private struct TicksShape: Shape {
    var read: Bool

    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18, sy = rect.height / 12
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }
        var path = Path()
        path.move(to: p(1.5, 6.5))
        path.addLine(to: p(4.6, 9.6))
        path.addLine(to: p(10.4, 2.6))
        if read {
            path.move(to: p(8.3, 9.1))
            path.addLine(to: p(8.8, 9.6))
            path.addLine(to: p(14.6, 2.6))
        }
        return path
    }
}
