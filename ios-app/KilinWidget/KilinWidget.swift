import SwiftUI
import WidgetKit

/*
  Виджет Kilin: сколько непрочитанных и кто написал последним.
  Данные — снимок WidgetSnapshot, который приложение кладёт в группу
  приложений при каждом обновлении списка чатов. Сеть виджет не трогает.
  Нажатие открывает чат (kilin://chat/<id>) или список чатов.
*/

struct ChatsEntry: TimelineEntry {
    var date: Date
    var snapshot: WidgetSnapshot
}

struct ChatsProvider: TimelineProvider {
    func placeholder(in context: Context) -> ChatsEntry {
        ChatsEntry(date: .now, snapshot: .preview)
    }

    func getSnapshot(in context: Context, completion: @escaping (ChatsEntry) -> Void) {
        let saved = WidgetSnapshot.load()
        completion(ChatsEntry(date: .now, snapshot: context.isPreview && saved.chats.isEmpty ? .preview : saved))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ChatsEntry>) -> Void) {
        // Обновляет приложение (reloadAllTimelines); час — страховка.
        let entry = ChatsEntry(date: .now, snapshot: WidgetSnapshot.load())
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(3600))))
    }
}

@main
struct KilinWidgetBundle: WidgetBundle {
    var body: some Widget {
        ChatsWidget()
    }
}

struct ChatsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KilinChats", provider: ChatsProvider()) { entry in
            ChatsWidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName(L("Чаты Kilin"))
        .description(L("Непрочитанные и последние разговоры."))
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}

struct ChatsWidgetView: View {
    var entry: ChatsEntry
    @Environment(\.widgetFamily) private var family

    private var snapshot: WidgetSnapshot { entry.snapshot }

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Image(systemName: "bubble.left.fill").font(.caption)
                    Text(snapshot.totalUnread > 99 ? "99+" : "\(snapshot.totalUnread)")
                        .font(.headline.monospacedDigit())
                }
            }
            .widgetURL(URL(string: "kilin://chats"))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Label(unreadTitle, systemImage: "bubble.left.fill")
                    .font(.headline)
                if let first = snapshot.chats.first(where: { $0.unread > 0 }) ?? snapshot.chats.first {
                    Text("\(first.name): \(first.lastText)")
                        .font(.caption)
                        .lineLimit(2)
                }
            }
            .widgetURL(URL(string: "kilin://chats"))
        case .systemMedium:
            medium
        default:
            small
        }
    }

    private var unreadTitle: String {
        snapshot.totalUnread == 0 ? L("Всё прочитано") : L("Непрочитанных: %@", "\(snapshot.totalUnread)")
    }

    private var small: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .foregroundStyle(.tint)
                Spacer()
                if snapshot.totalUnread > 0 {
                    Text(snapshot.totalUnread > 99 ? "99+" : "\(snapshot.totalUnread)")
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(.tint, in: .capsule)
                }
            }
            Spacer(minLength: 0)
            if let chat = snapshot.chats.first(where: { $0.unread > 0 }) ?? snapshot.chats.first {
                Text(chat.name)
                    .font(.headline)
                    .lineLimit(1)
                Text(chat.lastText.isEmpty ? L("Нет сообщений") : chat.lastText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            } else {
                Text("Откройте Kilin, чтобы здесь появились чаты")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .widgetURL(snapshot.chats.first(where: { $0.unread > 0 }).flatMap(chatURL) ?? URL(string: "kilin://chats"))
    }

    private var medium: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(unreadTitle)
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .foregroundStyle(.tint)
            }
            if snapshot.chats.isEmpty {
                Spacer()
                Text("Откройте Kilin, чтобы здесь появились чаты")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
            } else {
                ForEach(snapshot.chats.prefix(3)) { chat in
                    Link(destination: chatURL(chat) ?? URL(string: "kilin://chats")!) {
                        HStack(spacing: 8) {
                            WidgetAvatar(chat: chat)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(chat.name).font(.caption.weight(.semibold)).lineLimit(1)
                                Text(chat.lastText).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            if chat.unread > 0 {
                                Text("\(chat.unread)")
                                    .font(.caption2.weight(.bold).monospacedDigit())
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .background(chat.muted ? AnyShapeStyle(Color.gray) : AnyShapeStyle(.tint), in: .capsule)
                            }
                        }
                    }
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func chatURL(_ chat: WidgetSnapshot.Chat) -> URL? {
        URL(string: "kilin://chat/" + APIClient.segment(chat.id))
    }
}

/// Кружок: эмодзи или первая буква на цвете чата.
struct WidgetAvatar: View {
    var chat: WidgetSnapshot.Chat

    var body: some View {
        ZStack {
            Circle().fill(background)
            if let emoji = chat.emoji {
                Text(emoji).font(.caption)
            } else {
                Text(String(chat.name.prefix(1)).uppercased())
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
            }
        }
        .frame(width: 26, height: 26)
    }

    private var background: AnyShapeStyle {
        let style = AvatarStyle(avatar: nil, emoji: chat.emoji, color: chat.color, gradient: chat.gradient)
        return Palette.background(for: style) ?? AnyShapeStyle(Palette.fallbackColor(for: chat.name))
    }
}
