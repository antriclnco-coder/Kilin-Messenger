import SwiftUI

struct ChatListView: View {
    @Environment(AppModel.self) private var app
    @State private var showNewChat = false
    @State private var filter = ""

    private var chats: [ChatSummary] {
        let all = app.chatList.chats
        let query = filter.trimmingCharacters(in: .whitespaces).lowercased()
        guard !query.isEmpty else { return all }
        return all.filter {
            $0.displayName.lowercased().contains(query) || ($0.lastMessage?.text.lowercased().contains(query) ?? false)
        }
    }

    var body: some View {
        content
            .navigationTitle("Чаты")
            .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Поиск по чатам")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Новый чат", systemImage: "square.and.pencil") { showNewChat = true }
                }
            }
            .refreshable { await app.chatList.refresh() }
            .sheet(isPresented: $showNewChat) {
                NewChatView()
                    .environment(app)
            }
    }

    @ViewBuilder
    private var content: some View {
        if !app.chatList.loaded {
            if let error = app.chatList.error {
                ContentUnavailableView {
                    Label("Нет связи", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(error)
                } actions: {
                    Button("Повторить") { Task { await app.chatList.refresh() } }
                        .buttonStyle(.glass)
                }
            } else {
                ProgressView("Загрузка…")
            }
        } else if chats.isEmpty {
            if filter.isEmpty {
                ContentUnavailableView {
                    Label("Пока пусто", systemImage: "bubble.left.and.bubble.right")
                } description: {
                    Text("Найдите друзей по имени и начните переписку.")
                } actions: {
                    Button("Новый чат") { showNewChat = true }
                        .buttonStyle(.glassProminent)
                }
            } else {
                ContentUnavailableView.search(text: filter)
            }
        } else {
            List {
                ForEach(chats) { chat in
                    // Ссылка прозрачная — без системной стрелки справа.
                    ChatRow(chat: chat, showsDivider: chat.id != chats.last?.id)
                    .background {
                        NavigationLink(value: ChatRoute.chat(chat.id)) { EmptyView() }
                            .opacity(0)
                    }
                    .listRowInsets(EdgeInsets(top: 0, leading: ChatRow.inset, bottom: 0, trailing: ChatRow.inset))
                    .listRowSeparator(.hidden)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button {
                            Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                        } label: {
                            Label(chat.muted ? "Со звуком" : "Без звука", systemImage: chat.muted ? "bell" : "bell.slash")
                        }
                        .tint(.indigo)
                    }
                    .swipeActions(edge: .leading) {
                        if chat.unread > 0 {
                            Button {
                                app.chatList.markRead(chat.id)
                                Task { _ = try? await app.api.messages(chat.id, markRead: true, limit: 1) }
                            } label: {
                                Label("Прочитано", systemImage: "checkmark.message")
                            }
                            .tint(.blue)
                        }
                    }
                    .contextMenu {
                        Button(chat.muted ? "Включить звук" : "Без звука", systemImage: chat.muted ? "bell" : "bell.slash") {
                            Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                        }
                        if chat.isPersonal {
                            Button("Позвонить", systemImage: "phone") { app.call(chat) }
                            Button("Профиль", systemImage: "person.crop.circle") {
                                app.chatPath.append(.profile(chat.name))
                            }
                        }
                    }
                }
            }
            .listStyle(.plain)
            .contentMargins(.top, 4, for: .scrollContent)
        }
    }
}

/// Строка чата. Сетка: аватар 56 pt, отступ 14 pt, справа две строки —
/// имя и время по одной базовой линии, превью (до двух строк) и счётчик.
/// Вместо системных линий — тонкий разделитель от начала текста,
/// который растворяется к правому краю.
struct ChatRow: View {
    var chat: ChatSummary
    var showsDivider = true

    static let inset: CGFloat = 16
    static let avatarSize: CGFloat = 56
    static let spacing: CGFloat = 14

    @Environment(\.displayScale) private var displayScale

    private var hasUnread: Bool { chat.unread > 0 }

    var body: some View {
        HStack(alignment: .center, spacing: Self.spacing) {
            ChatAvatar(chat: chat, size: Self.avatarSize)

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    HStack(spacing: 4) {
                        Text(chat.displayName)
                            .font(.body.weight(.semibold))
                            .lineLimit(1)
                        if chat.isSupport { VerifiedBadge() }
                        if chat.stranger { StrangerTag() }
                        if chat.muted {
                            Image(systemName: "bell.slash.fill")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                                .accessibilityLabel("Без звука")
                        }
                    }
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
                                .foregroundStyle(hasUnread && !chat.muted ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                        }
                        .fixedSize()
                    }
                }

                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    preview
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                    if hasUnread {
                        UnreadBadge(count: chat.unread, muted: chat.muted)
                    }
                }
            }
        }
        .padding(.vertical, 10)
        .frame(minHeight: Self.avatarSize + 20)
        .overlay(alignment: .bottom) {
            if showsDivider {
                LinearGradient(
                    colors: [Color.primary.opacity(0.12), Color.primary.opacity(0)],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(height: 1 / displayScale)
                .padding(.leading, Self.avatarSize + Self.spacing)
                .padding(.trailing, -Self.inset)
                .accessibilityHidden(true)
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var preview: some View {
        if let typing = Formatters.typing(chat.typing, isGroup: chat.kind == .group) {
            TypingLabel(text: typing)
        } else if let last = chat.lastMessage {
            // Один Text, чтобы перенос на вторую строку шёл сплошным потоком.
            let author = last.isOwn && chat.kind != .saved
                ? Text("Вы: ").foregroundStyle(.primary.opacity(0.75))
                : Text("")
            let icon = last.attachment.map { Text("\(Image(systemName: $0.symbol)) ") } ?? Text("")
            let summary = last.text.isEmpty ? (last.attachment?.label ?? "") : last.text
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
            .fixedSize()
            .accessibilityLabel("\(count) непрочитанных")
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

/// Одна галочка — доставлено, две — прочитано.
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
            .accessibilityLabel(read ? "Прочитано" : "Доставлено")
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
