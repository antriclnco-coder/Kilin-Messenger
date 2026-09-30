import SwiftUI

/// Вместо поля ввода у подписчика — одна кнопка звука, как в Telegram:
/// писать в канал нельзя.
struct ChannelFooter: View {
    var muted: Bool
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Label(
                muted ? L("Включить уведомления") : L("Выключить уведомления"),
                systemImage: muted ? "bell" : "bell.slash"
            )
            .font(.body.weight(.medium))
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .sensoryFeedback(.selection, trigger: muted)
    }
}

/// Публичный канал без подписки: карточка, последние посты (только чтение)
/// и кнопка «Подписаться». Открывается по ссылке `kilin://channel/<имя>`
/// и из поиска каналов.
struct ChannelPreviewSheet: View {
    var card: ChannelCard

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var posts: [Message] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var joining = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(spacing: 8) {
                        AvatarView(name: card.title, style: card.style, size: 88)
                        Text(card.title)
                            .font(.title2.weight(.bold))
                            .multilineTextAlignment(.center)
                        Text("@\(card.username) · \(Formatters.subscribers(card.subscribers))")
                            .foregroundStyle(.secondary)
                        if !card.description.isEmpty {
                            Text(card.description)
                                .font(.subheadline)
                                .multilineTextAlignment(.center)
                                .padding(.top, 2)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                }

                Section {
                    Button {
                        joining = true
                        Task {
                            await app.joinChannel(card)
                            joining = false
                        }
                    } label: {
                        Group {
                            if joining {
                                ProgressView()
                            } else {
                                Text("Подписаться").fontWeight(.semibold)
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 30)
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(joining)
                    .listRowBackground(Color.clear)
                }

                Section("Последние посты") {
                    if !loaded {
                        ProgressView().frame(maxWidth: .infinity)
                    } else if let error {
                        Text(error).foregroundStyle(.secondary)
                    } else if posts.isEmpty {
                        Text("Постов пока нет").foregroundStyle(.secondary)
                    }
                    ForEach(posts.reversed()) { post in
                        ChannelPostPreview(post: post)
                    }
                }
            }
            .navigationTitle("Канал")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть", systemImage: "xmark") { dismiss() }
                }
            }
            .task { await load() }
        }
    }

    private func load() async {
        do {
            posts = try await app.api.channelPosts(card.username, limit: 20).messages
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }
}

/// Пост в превью: текст, пометка о вложении, время и просмотры.
private struct ChannelPostPreview: View {
    var post: Message

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let attachment = post.attachment {
                Label(attachment.label, systemImage: attachment.kind.symbol)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            if !post.text.isEmpty {
                Text(post.text)
                    .lineLimit(8)
            }
            HStack(spacing: 8) {
                if let views = post.views {
                    Label("\(views)", systemImage: "eye")
                }
                Text(Formatters.listStamp(post.date))
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }
}
