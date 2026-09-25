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
                    NavigationLink(value: ChatRoute.chat(chat.id)) {
                        ChatRow(chat: chat)
                    }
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
        }
    }
}

struct ChatRow: View {
    var chat: ChatSummary

    var body: some View {
        HStack(spacing: 12) {
            ChatAvatar(chat: chat, size: 54)

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 4) {
                    Text(chat.displayName)
                        .font(.headline)
                        .lineLimit(1)
                    if chat.isSupport { VerifiedBadge() }
                    if chat.muted {
                        Image(systemName: "bell.slash.fill")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .accessibilityLabel("Без звука")
                    }
                    Spacer(minLength: 4)
                    if let last = chat.lastMessage {
                        if last.isOwn {
                            ReadTicks(read: last.read)
                                .font(.caption2)
                        }
                        Text(Formatters.listStamp(Date(timeIntervalSince1970: last.timestamp / 1000)))
                            .font(.caption)
                            .foregroundStyle(chat.unread > 0 && !chat.muted ? Color.accentColor : .secondary)
                    }
                }

                HStack(alignment: .top, spacing: 6) {
                    preview
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if chat.unread > 0 {
                        Text(chat.unread > 99 ? "99+" : "\(chat.unread)")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(chat.muted ? Color.gray : Color.accentColor, in: .capsule)
                            .accessibilityLabel("\(chat.unread) непрочитанных")
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var preview: some View {
        if let typing = Formatters.typing(chat.typing, isGroup: chat.kind == .group) {
            TypingLabel(text: typing)
        } else if let last = chat.lastMessage {
            HStack(spacing: 4) {
                if last.isOwn && chat.kind != .saved {
                    Text("Вы:").foregroundStyle(.primary.opacity(0.7))
                }
                if let kind = last.attachment {
                    Image(systemName: kind.symbol)
                }
                Text(last.text.isEmpty ? (last.attachment?.label ?? "") : last.text)
            }
        } else if chat.isSaved {
            Text("Заметки и пересланное — только для вас")
        } else if chat.stranger {
            Text("Новый собеседник")
        } else {
            Text("Нет сообщений")
        }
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
        .foregroundStyle(Color.accentColor)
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
struct ReadTicks: View {
    var read: Bool

    var body: some View {
        ZStack(alignment: .leading) {
            Image(systemName: "checkmark")
            if read {
                Image(systemName: "checkmark").offset(x: 4)
            }
        }
        .fontWeight(.semibold)
        .padding(.trailing, read ? 4 : 0)
        .accessibilityLabel(read ? "Прочитано" : "Доставлено")
    }
}
