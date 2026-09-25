import SwiftUI

/// Профиль другого пользователя.
struct ProfileView: View {
    var username: String

    @Environment(AppModel.self) private var app
    @State private var profile: PublicProfile?
    @State private var isOwn = false
    @State private var error: String?
    @State private var reporting = false
    @State private var confirmBlock = false

    private var dmChat: ChatSummary? {
        app.chatList.chats.first { $0.kind == .dm && $0.name == username }
    }
    private var isBlocked: Bool { app.blocked.contains(username) }
    private var isSupport: Bool { username == SupportAccount.username }

    var body: some View {
        List {
            Section {
                VStack(spacing: 12) {
                    AvatarView(
                        name: profile?.displayName ?? username,
                        style: profile?.style ?? .empty,
                        size: 108,
                        online: profile?.online == true && !isSupport
                    )
                    HStack(spacing: 6) {
                        Text(profile?.displayName ?? username)
                            .font(.title2.weight(.bold))
                        if isSupport { VerifiedBadge() }
                    }
                    Text("@\(username)")
                        .foregroundStyle(.secondary)
                    if let profile, !isSupport {
                        Text(Formatters.presence(online: profile.online, lastSeenAt: profile.lastSeenAt))
                            .font(.subheadline)
                            .foregroundStyle(profile.online ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .listRowBackground(Color.clear)
            }

            if !isOwn {
                Section {
                    GlassEffectContainer(spacing: 12) {
                        HStack(spacing: 12) {
                            actionButton("Написать", systemImage: "bubble.left.fill") {
                                Task { await app.startChat(with: username) }
                            }
                            if !isSupport && !isBlocked {
                                actionButton("Позвонить", systemImage: "phone.fill") {
                                    if let dmChat {
                                        app.call(dmChat)
                                    } else {
                                        Task {
                                            await app.startChat(with: username)
                                            if let chat = app.chatList.chats.first(where: { $0.kind == .dm && $0.name == username }) {
                                                app.call(chat)
                                            }
                                        }
                                    }
                                }
                            }
                            if let dmChat {
                                actionButton(dmChat.muted ? "Со звуком" : "Без звука", systemImage: dmChat.muted ? "bell.fill" : "bell.slash.fill") {
                                    Task { await app.chatList.setMuted(dmChat.id, !dmChat.muted) }
                                }
                            }
                        }
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }

            if let profile {
                Section {
                    if !profile.bio.isEmpty {
                        LabeledContent("О себе") {
                            Text(profile.bio).multilineTextAlignment(.trailing)
                        }
                    }
                    if let since = profile.memberSince {
                        LabeledContent("В Kilin", value: Formatters.memberSince(since).replacingOccurrences(of: "в Kilin ", with: ""))
                    }
                }
            }

            if !isOwn && !isSupport {
                Section {
                    Button(isBlocked ? "Разблокировать" : "Заблокировать", systemImage: "hand.raised.fill", role: isBlocked ? nil : .destructive) {
                        if isBlocked {
                            Task { await app.setBlocked(username, false) }
                        } else {
                            confirmBlock = true
                        }
                    }
                    Button("Пожаловаться", systemImage: "exclamationmark.bubble.fill", role: .destructive) {
                        reporting = true
                    }
                } footer: {
                    Text("Заблокированный пользователь не сможет писать вам в личку и звонить.")
                }
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
        }
        .navigationTitle("Профиль")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .confirmationDialog("Заблокировать @\(username)?", isPresented: $confirmBlock, titleVisibility: .visible) {
            Button("Заблокировать", role: .destructive) {
                Task { await app.setBlocked(username, true) }
            }
        }
        .sheet(isPresented: $reporting) {
            ReportView(chatId: dmChat?.id, messageId: nil, username: username)
                .environment(app)
                .presentationDetents([.medium])
        }
    }

    private func actionButton(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: systemImage).font(.title3)
                Text(title).font(.caption.weight(.medium))
            }
            .frame(maxWidth: .infinity, minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 18))
    }

    private func load() async {
        do {
            let response = try await app.api.profile(username: username)
            profile = response.profile
            isOwn = response.own
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
