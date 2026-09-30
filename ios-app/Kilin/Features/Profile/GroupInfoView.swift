import SwiftUI
import UIKit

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
    @State private var inviteCode: String?
    @State private var loadingInvite = false
    @State private var confirmResetInvite = false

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
                        .accessibilityLabel(info.isAdmin ? L("Изменить аватар группы") : L("Аватар группы"))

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

                if info.isAdmin {
                    inviteSection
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
                        Task { await addMembers(names) }
                    },
                    existingMembers: Set(info?.members.compactMap(\.username) ?? []),
                    addMode: true
                )
                .environment(app)
            }
        }
        .confirmationDialog("Заменить ссылку?", isPresented: $confirmResetInvite, titleVisibility: .visible) {
            Button("Заменить", role: .destructive) { Task { await loadInvite(reset: true) } }
        } message: {
            Text("Старая ссылка перестанет работать — по ней больше нельзя будет вступить.")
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
                Text(isMe ? L("%@ (вы)", "\(member.displayName)") : member.displayName)
                if member.admin {
                    Text("администратор").font(.caption).foregroundStyle(.tint)
                } else {
                    Text(member.online ? L("в сети") : L("не в сети")).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if info.isAdmin && !isMe {
                Menu {
                    Button(member.admin ? L("Снять админа") : L("Сделать админом"), systemImage: "star") {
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

    // MARK: Ссылка-приглашение

    private var inviteURL: URL? {
        inviteCode.map { AppConfig.serverURL.appending(path: "join").appending(path: $0) }
    }

    @ViewBuilder
    private var inviteSection: some View {
        Section {
            if let url = inviteURL {
                ShareLink(item: url, subject: Text("Приглашение в группу"), message: Text("Вступайте в группу в Kilin")) {
                    Label("Поделиться ссылкой", systemImage: "square.and.arrow.up")
                }
                Button("Скопировать ссылку", systemImage: "doc.on.doc") {
                    UIPasteboard.general.url = url
                    app.notice = L("Ссылка скопирована")
                }
                Button("Заменить ссылку", systemImage: "arrow.triangle.2.circlepath", role: .destructive) {
                    confirmResetInvite = true
                }
            } else {
                Button {
                    Task { await loadInvite(reset: false) }
                } label: {
                    LabeledContent {
                        if loadingInvite { ProgressView() }
                    } label: {
                        Label("Создать ссылку-приглашение", systemImage: "link.badge.plus")
                    }
                }
                .disabled(loadingInvite)
            }
        } header: {
            Text("Ссылка-приглашение")
        } footer: {
            if let url = inviteURL {
                Text(L("%@\nПо ссылке вступит любой, у кого есть Kilin, — даже если он запретил добавлять себя в группы.", "\(url.absoluteString)"))
            } else {
                Text("Отправьте ссылку в любой мессенджер — по ней можно вступить в группу самому.")
            }
        }
    }

    private func loadInvite(reset: Bool) async {
        loadingInvite = true
        defer { loadingInvite = false }
        do {
            inviteCode = try await app.api.inviteLink(chatId, reset: reset)
            if reset { app.notice = L("Ссылка заменена") }
        } catch {
            app.notice = error.localizedDescription
        }
    }

    /// Добавить участников; кто запретил приглашать себя — сообщаем, что его пропустили.
    private func addMembers(_ names: [String]) async {
        do {
            let result = try await app.api.addMembers(chatId, usernames: names)
            await load()
            await app.chatList.refresh()
            if let skipped = result.skipped, !skipped.isEmpty {
                let list = skipped.map { "@\($0)" }.joined(separator: ", ")
                app.notice = L("%@ не разрешает добавлять себя в группы — отправьте ссылку-приглашение", "\(list)")
            }
        } catch {
            app.notice = error.localizedDescription
        }
    }

    private func load() async {
        do {
            let loaded = try await app.api.chatInfo(chatId)
            info = loaded
            if let code = loaded.inviteCode { inviteCode = code }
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
