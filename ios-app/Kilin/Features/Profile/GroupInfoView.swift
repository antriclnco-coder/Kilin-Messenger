import SwiftUI

/// Информация о группе: участники, админы, название и аватар.
struct GroupInfoView: View {
    var chatId: String

    @Environment(AppModel.self) private var app
    @State private var info: ChatInfo?
    @State private var error: String?
    @State private var editingTitle = false
    @State private var newTitle = ""
    @State private var editingAvatar = false
    @State private var addingMembers = false
    @State private var confirmLeave = false

    var body: some View {
        List {
            if let info {
                Section {
                    VStack(spacing: 10) {
                        Button {
                            if info.isAdmin { editingAvatar = true }
                        } label: {
                            AvatarView(name: info.title, style: info.style, size: 100)
                                .overlay(alignment: .bottomTrailing) {
                                    if info.isAdmin {
                                        Image(systemName: "pencil")
                                            .font(.caption.weight(.bold))
                                            .frame(width: 28, height: 28)
                                            .glassEffect(.regular, in: .circle)
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(info.isAdmin ? "Изменить аватар группы" : "Аватар группы")

                        Text(info.title).font(.title2.weight(.bold))
                        Text(Formatters.members(info.membersCount)).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                }

                Section {
                    Toggle(isOn: Binding(
                        get: { app.chatList.chat(chatId)?.muted ?? info.muted },
                        set: { value in Task { await app.chatList.setMuted(chatId, value) } }
                    )) {
                        Label("Без звука", systemImage: "bell.slash")
                    }
                    if info.isAdmin {
                        Button("Изменить название", systemImage: "character.cursor.ibeam") {
                            newTitle = info.title
                            editingTitle = true
                        }
                        Button("Добавить участников", systemImage: "person.badge.plus") { addingMembers = true }
                    }
                }

                Section("Участники") {
                    ForEach(info.members) { member in
                        memberRow(member, info: info)
                    }
                }

                Section {
                    Button("Покинуть группу", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        confirmLeave = true
                    }
                }
            } else if let error {
                ContentUnavailableView("Не удалось загрузить", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("О группе")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .alert("Название группы", isPresented: $editingTitle) {
            TextField("Название", text: $newTitle)
            Button("Сохранить") { Task { await update(["title": newTitle]) } }
            Button("Отмена", role: .cancel) {}
        }
        .sheet(isPresented: $editingAvatar) {
            if let info {
                AvatarEditorView(name: info.title, initial: info.style) { style in
                    Task {
                        await update([
                            "avatar": style.avatar ?? NSNull(),
                            "emoji": style.emoji ?? NSNull(),
                            "color": style.color ?? NSNull(),
                            "gradient": style.gradient ?? NSNull(),
                        ])
                    }
                }
            }
        }
        .sheet(isPresented: $addingMembers) {
            NavigationStack {
                CreateGroupView(
                    onCreated: { joined in
                        let names = joined.split(separator: ",").map(String.init)
                        Task {
                            await perform("addMembers", ["usernames": names])
                        }
                    },
                    existingMembers: Set(info?.members.compactMap(\.username) ?? []),
                    addMode: true
                )
                .environment(app)
            }
        }
        .confirmationDialog("Покинуть группу?", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("Покинуть", role: .destructive) {
                Task {
                    await perform("leave", [:])
                    app.chatPath = []
                    await app.chatList.refresh()
                }
            }
        }
    }

    @ViewBuilder
    private func memberRow(_ member: ChatMember, info: ChatInfo) -> some View {
        let isMe = member.username == app.myUsername
        HStack(spacing: 12) {
            AvatarView(name: member.displayName, style: member.style, size: 40, online: member.online, assistant: KilinAssistant.isKilin(member.username))
            VStack(alignment: .leading, spacing: 2) {
                Text(isMe ? "\(member.displayName) (вы)" : member.displayName)
                if member.admin {
                    Text("администратор").font(.caption).foregroundStyle(.tint)
                } else {
                    Text(member.online ? "в сети" : "не в сети").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if info.isAdmin && !isMe {
                Menu {
                    Button(member.admin ? "Снять админа" : "Сделать админом", systemImage: "star") {
                        Task { await perform("setAdmin", ["memberId": member.id, "admin": !member.admin]) }
                    }
                    Button("Удалить из группы", systemImage: "person.badge.minus", role: .destructive) {
                        Task { await perform("removeMember", ["memberId": member.id]) }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3)
                }
                .accessibilityLabel("Действия с участником")
            }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            if let username = member.username, !isMe { app.chatPath.append(.profile(username)) }
        }
    }

    private func load() async {
        do {
            info = try await app.api.chatInfo(chatId)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func update(_ fields: [String: Any]) async {
        await perform("update", fields)
    }

    private func perform(_ action: String, _ extra: [String: Any]) async {
        do {
            try await app.api.chatAction(chatId, action: action, extra: extra)
            if action != "leave" { await load() }
            await app.chatList.refresh()
        } catch {
            app.notice = error.localizedDescription
        }
    }
}
