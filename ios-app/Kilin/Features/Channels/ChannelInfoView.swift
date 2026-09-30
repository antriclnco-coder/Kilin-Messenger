import SwiftUI
import UIKit

/// «О канале»: описание, ссылка, админы, подписчики и настройки — по правам.
struct ChannelInfoView: View {
    var chatId: String

    @Environment(AppModel.self) private var app
    @State private var info: ChatInfo?
    @State private var error: String?
    @State private var editingAvatar = false
    @State private var showSettings = false
    @State private var addingMembers = false
    @State private var confirmLeave = false
    @State private var confirmDelete = false
    @State private var confirmResetInvite = false
    @State private var reporting = false
    @State private var editingAdmin: ChatMember?
    @State private var inviteCode: String?
    @State private var loadingInvite = false

    private var channel: ChannelInfo? { info?.channel }
    private var canManage: Bool { channel?.rights.manage == true }
    private var canInvite: Bool { channel?.rights.invite == true }

    var body: some View {
        List {
            if let info, let channel {
                header(info, channel)
                actions(info, channel)
                if let username = channel.username {
                    publicLinkSection(username)
                } else if canInvite {
                    inviteSection
                }
                adminsSection(info, channel)
                if channel.isAdmin {
                    peopleSection(info, channel)
                }
                dangerSection(channel)
            } else if let error {
                ContentUnavailableView("Не удалось загрузить", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("О канале")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $editingAvatar) {
            if let info {
                AvatarEditorView(name: info.title, initial: info.style) { style in
                    Task {
                        await perform("update", [
                            "avatar": style.avatar ?? NSNull(),
                            "emoji": style.emoji ?? NSNull(),
                            "color": style.color ?? NSNull(),
                            "gradient": style.gradient ?? NSNull(),
                        ])
                    }
                }
            }
        }
        .sheet(isPresented: $showSettings) {
            if let info, let channel {
                ChannelSettingsView(chatId: chatId, title: info.title, channel: channel) {
                    Task {
                        await load()
                        await app.chatList.refresh()
                    }
                }
                .environment(app)
            }
        }
        .sheet(isPresented: $addingMembers) {
            NavigationStack {
                CreateGroupView(
                    onCreated: { joined in
                        let names = joined.split(separator: ",").map(String.init)
                        Task { await addMembers(names) }
                    },
                    existingMembers: [],
                    addMode: true
                )
                .environment(app)
            }
        }
        .sheet(isPresented: $reporting) {
            ReportView(chatId: chatId, messageId: nil, username: nil)
                .environment(app)
                .presentationDetents([.medium])
        }
        .sheet(item: $editingAdmin) { admin in
            AdminRightsSheet(chatId: chatId, admin: admin) {
                Task {
                    await load()
                    await app.chatList.refresh()
                }
            }
            .environment(app)
            .presentationDetents([.medium, .large])
        }
        .confirmationDialog("Заменить ссылку?", isPresented: $confirmResetInvite, titleVisibility: .visible) {
            Button("Заменить", role: .destructive) { Task { await loadInvite(reset: true) } }
        } message: {
            Text("Старая ссылка перестанет работать — по ней больше нельзя будет подписаться.")
        }
        .confirmationDialog("Покинуть канал?", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("Покинуть", role: .destructive) {
                Task {
                    if await perform("leave", [:]) {
                        app.chatPath = []
                        await app.chatList.refresh()
                    }
                }
            }
        }
        .confirmationDialog("Удалить канал?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Удалить канал", role: .destructive) {
                Task {
                    if await perform("deleteChannel", [:]) {
                        app.chatPath = []
                        await app.chatList.refresh()
                    }
                }
            }
        } message: {
            Text("Канал, все его посты и подписчики будут удалены без возможности восстановления.")
        }
    }

    // MARK: Разделы

    @ViewBuilder
    private func header(_ info: ChatInfo, _ channel: ChannelInfo) -> some View {
        Section {
            VStack(spacing: 10) {
                Button {
                    if canManage { editingAvatar = true }
                } label: {
                    AvatarView(name: info.title, style: info.style, size: 100)
                        .overlay(alignment: .bottomTrailing) {
                            if canManage {
                                Image(systemName: "pencil")
                                    .font(.caption.weight(.bold))
                                    .frame(width: 28, height: 28)
                                    .glassEffect(.regular, in: .circle)
                            }
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(canManage ? L("Изменить аватар канала") : L("Аватар канала"))

                Text(info.title).font(.title2.weight(.bold)).multilineTextAlignment(.center)
                Text(L("Канал · %@", "\(Formatters.subscribers(info.membersCount))")).foregroundStyle(.secondary)
                if !channel.description.isEmpty {
                    Text(channel.description)
                        .font(.subheadline)
                        .multilineTextAlignment(.center)
                        .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
        }
    }

    @ViewBuilder
    private func actions(_ info: ChatInfo, _ channel: ChannelInfo) -> some View {
        Section {
            Toggle(isOn: Binding(
                get: { app.chatList.chat(chatId)?.muted ?? info.muted },
                set: { value in Task { await app.chatList.setMuted(chatId, value) } }
            )) {
                Label("Без звука", systemImage: "bell.slash")
            }
            if canManage {
                Button("Настройки канала", systemImage: "gearshape") { showSettings = true }
            }
            if canInvite {
                Button("Добавить подписчиков", systemImage: "person.badge.plus") { addingMembers = true }
            }
        }
    }

    @ViewBuilder
    private func publicLinkSection(_ username: String) -> some View {
        let url = ChannelLink.url(username)
        Section {
            ShareLink(item: url, subject: Text("Канал в Kilin"), message: Text("Подписывайтесь на канал в Kilin")) {
                Label("Поделиться ссылкой", systemImage: "square.and.arrow.up")
            }
            Button("Скопировать ссылку", systemImage: "doc.on.doc") {
                UIPasteboard.general.url = url
                app.notice = L("Ссылка скопирована")
            }
        } header: {
            Text("Ссылка на канал")
        } footer: {
            Text("@\(username)\n\(url.absoluteString)")
        }
    }

    private var inviteURL: URL? {
        inviteCode.map { AppConfig.serverURL.appending(path: "join").appending(path: $0) }
    }

    @ViewBuilder
    private var inviteSection: some View {
        Section {
            if let url = inviteURL {
                ShareLink(item: url, subject: Text("Приглашение в канал"), message: Text("Подписывайтесь на канал в Kilin")) {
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
            Text("Канал частный: подписаться можно только по этой ссылке.")
        }
    }

    @ViewBuilder
    private func adminsSection(_ info: ChatInfo, _ channel: ChannelInfo) -> some View {
        Section("Администраторы") {
            ForEach(info.members) { member in
                let isMe = member.username == app.myUsername
                HStack(spacing: 12) {
                    AvatarView(name: member.displayName, style: member.style, size: 40)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isMe ? L("%@ (вы)", "\(member.displayName)") : member.displayName)
                        Text((member.role ?? .admin).title).font(.caption).foregroundStyle(.tint)
                    }
                    Spacer()
                    if channel.isOwner && member.role != .owner {
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    if channel.isOwner && member.role != .owner {
                        editingAdmin = member
                    } else if let username = member.username, !isMe {
                        app.chatPath.append(.profile(username))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func peopleSection(_ info: ChatInfo, _ channel: ChannelInfo) -> some View {
        Section {
            NavigationLink {
                ChannelPeopleView(chatId: chatId, isOwner: channel.isOwner, canManage: channel.rights.manage) {
                    Task {
                        await load()
                        await app.chatList.refresh()
                    }
                }
            } label: {
                LabeledContent("Подписчики", value: "\(max(info.membersCount - info.members.count, 0))")
            }
        }
    }

    @ViewBuilder
    private func dangerSection(_ channel: ChannelInfo) -> some View {
        Section {
            if channel.isOwner {
                Button("Удалить канал", systemImage: "trash", role: .destructive) { confirmDelete = true }
            } else {
                Button("Покинуть канал", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    confirmLeave = true
                }
                Button("Пожаловаться на канал", systemImage: "exclamationmark.bubble", role: .destructive) {
                    reporting = true
                }
            }
        } footer: {
            if channel.isOwner {
                Text("Владелец не может выйти из канала: передайте его другому в списке подписчиков или удалите.")
            }
        }
    }

    // MARK: Загрузка и действия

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

    /// Добавить подписчиков; кто запретил приглашать себя — сообщаем, что его пропустили.
    private func addMembers(_ names: [String]) async {
        do {
            let result = try await app.api.addMembers(chatId, usernames: names)
            await load()
            await app.chatList.refresh()
            if let skipped = result.skipped, !skipped.isEmpty {
                let list = skipped.map { "@\($0)" }.joined(separator: ", ")
                app.notice = L("%@ не разрешает добавлять себя — отправьте ссылку на канал", "\(list)")
            }
        } catch {
            app.notice = error.localizedDescription
        }
    }

    /// true — действие прошло.
    @discardableResult
    private func perform(_ action: String, _ extra: [String: Any]) async -> Bool {
        do {
            try await app.api.chatAction(chatId, action: action, extra: extra)
            if action != "leave" && action != "deleteChannel" { await load() }
            await app.chatList.refresh()
            return true
        } catch {
            app.notice = error.localizedDescription
            return false
        }
    }
}

// MARK: Настройки

/// Название, описание, публичное имя, подписи авторов и запрет пересылки.
struct ChannelSettingsView: View {
    var chatId: String
    var title: String
    var channel: ChannelInfo
    var onSaved: () -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var newTitle = ""
    @State private var about = ""
    @State private var isPublic = false
    @State private var username = ""
    @State private var status: UsernameStatus = .idle
    @State private var signatures = false
    @State private var protectedContent = false
    @State private var busy = false
    @State private var error: String?
    @State private var loaded = false

    private var cleanTitle: String { newTitle.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canSave: Bool {
        guard !busy, !cleanTitle.isEmpty else { return false }
        guard isPublic else { return true }
        // Своё прежнее имя проверять незачем.
        return username == channel.username || status == .available
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Название", text: $newTitle)
                        .onChange(of: newTitle) { _, new in
                            if new.count > Palette.maxChannelTitle { newTitle = String(new.prefix(Palette.maxChannelTitle)) }
                        }
                    TextField("Описание", text: $about, axis: .vertical)
                        .lineLimit(1...4)
                        .onChange(of: about) { _, new in
                            if new.count > Palette.maxChannelDescription { about = String(new.prefix(Palette.maxChannelDescription)) }
                        }
                }

                Section {
                    Toggle("Публичный канал", isOn: $isPublic.animation())
                } footer: {
                    Text(isPublic
                        ? L("Канал находят через поиск и открывают по ссылке.")
                        : L("Если сделать канал частным, поиск и ссылка по имени перестанут работать — останется ссылка-приглашение."))
                }

                if isPublic {
                    Section {
                        HStack {
                            Text("@").foregroundStyle(.secondary)
                            TextField("имя_канала", text: $username)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            if username != channel.username { UsernameStatusIcon(status: status) }
                        }
                    } header: {
                        Text("Имя канала")
                    } footer: {
                        if case .taken(let reason) = status, username != channel.username {
                            Text(reason)
                        } else {
                            Text(ChannelName.hint)
                        }
                    }
                }

                Section {
                    Toggle("Подписи авторов", isOn: $signatures)
                    Toggle("Запретить пересылку", isOn: $protectedContent)
                } footer: {
                    Text("С подписями под постом видно, какой админ его опубликовал. Пересылать посты канала, где она запрещена, нельзя.")
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Настройки канала")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Сохранить") { Task { await save() } }
                        .disabled(!canSave)
                }
            }
            .onAppear {
                guard !loaded else { return }
                loaded = true
                newTitle = title
                about = channel.description
                isPublic = channel.username != nil
                username = channel.username ?? ""
                signatures = channel.signatures
                protectedContent = channel.protectedContent
            }
            .task(id: isPublic ? username : "") { await checkName() }
        }
    }

    private func checkName() async {
        guard isPublic, loaded, username != channel.username else {
            status = .idle
            return
        }
        let name = username.trimmingCharacters(in: .whitespaces)
        if ChannelName.isValid(name) {
            status = .checking
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
        }
        if let next = await ChannelName.check(name, chatId: chatId, api: app.api), !Task.isCancelled { status = next }
    }

    private func save() async {
        var fields: [String: Any] = [:]
        if cleanTitle != title { fields["title"] = cleanTitle }
        let cleanAbout = about.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleanAbout != channel.description { fields["description"] = cleanAbout }
        if signatures != channel.signatures { fields["signatures"] = signatures }
        if protectedContent != channel.protectedContent { fields["protectedContent"] = protectedContent }
        let name = username.trimmingCharacters(in: .whitespaces)
        if isPublic {
            if name != channel.username { fields["username"] = name }
        } else if channel.username != nil {
            fields["username"] = NSNull()
        }
        guard !fields.isEmpty else {
            dismiss()
            return
        }
        busy = true
        defer { busy = false }
        do {
            try await app.api.chatAction(chatId, action: "update", extra: fields)
            onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Права админа

/// Права админа канала: включить нужные или снять админа. Только владелец.
struct AdminRightsSheet: View {
    var chatId: String
    var admin: ChatMember
    var onDone: () -> Void

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var rights = ChannelRights()
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 12) {
                        AvatarView(name: admin.displayName, style: admin.style, size: 44)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(admin.displayName)
                            if let username = admin.username {
                                Text("@\(username)").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section("Что разрешено") {
                    Toggle("Публиковать посты", isOn: $rights.post)
                    Toggle("Править чужие посты и закреплять", isOn: $rights.edit)
                    Toggle("Удалять чужие посты", isOn: $rights.delete)
                    Toggle("Добавлять подписчиков и делать ссылку", isOn: $rights.invite)
                    Toggle("Управлять каналом и подписчиками", isOn: $rights.manage)
                }
                Section {
                    Button("Снять права админа", systemImage: "person.badge.minus", role: .destructive) {
                        Task { await submit(admin: false) }
                    }
                    .disabled(busy)
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Администратор")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Сохранить") { Task { await submit(admin: true) } }
                        .disabled(busy || rights.isEmpty)
                }
            }
            .onAppear { rights = admin.rights ?? .standard }
        }
    }

    private func submit(admin isAdmin: Bool) async {
        busy = true
        defer { busy = false }
        do {
            try await app.api.chatAction(
                chatId, action: "setAdmin",
                extra: ["memberId": admin.id, "admin": isAdmin, "rights": rights.body]
            )
            onDone()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Подписчики

/// Подписчики и удалённые (чёрный список) — только для админов, постранично.
struct ChannelPeopleView: View {
    var chatId: String
    var isOwner: Bool
    var canManage: Bool
    var onChanged: () -> Void

    private enum Filter: String, CaseIterable, Identifiable {
        case subscribers, banned
        var id: String { rawValue }
        var title: String { self == .subscribers ? L("Подписчики") : L("Удалённые") }
    }

    private static let pageSize = 50

    @Environment(AppModel.self) private var app
    @State private var filter = Filter.subscribers
    @State private var people: [ChannelPerson] = []
    @State private var total = 0
    @State private var loading = false
    @State private var error: String?
    @State private var confirmTransfer: ChannelPerson?

    var body: some View {
        List {
            if canManage {
                Section {
                    Picker("Список", selection: $filter) {
                        ForEach(Filter.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                }
            }

            Section {
                if people.isEmpty && loading {
                    ProgressView().frame(maxWidth: .infinity)
                } else if people.isEmpty {
                    Text(error ?? (filter == .banned ? L("Никого не удаляли") : L("Подписчиков пока нет")))
                        .foregroundStyle(.secondary)
                }
                ForEach(people) { person in
                    row(person)
                        .onAppear {
                            if person.id == people.last?.id { Task { await load(reset: false) } }
                        }
                }
            } header: {
                Text("\(total)")
            }
        }
        .navigationTitle(filter.title)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: filter) { await load(reset: true) }
        .refreshable { await load(reset: true) }
        .confirmationDialog(
            L("Передать канал?"),
            isPresented: Binding(get: { confirmTransfer != nil }, set: { if !$0 { confirmTransfer = nil } }),
            titleVisibility: .visible,
            presenting: confirmTransfer
        ) { person in
            Button(L("Передать %@", "\(person.displayName)"), role: .destructive) {
                Task { await run("transferOwner", ["memberId": person.id]) }
            }
        } message: { _ in
            Text("Новый владелец сможет удалить канал и назначать админов. Вы останетесь админом.")
        }
    }

    @ViewBuilder
    private func row(_ person: ChannelPerson) -> some View {
        HStack(spacing: 12) {
            AvatarView(name: person.displayName, style: person.style, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(person.displayName)
                if let username = person.username {
                    Text("@\(username)").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if canManage {
                Menu {
                    if filter == .banned {
                        Button("Вернуть в список", systemImage: "arrow.uturn.backward") {
                            Task { await run("unbanMember", ["memberId": person.id]) }
                        }
                    } else {
                        if isOwner {
                            Button("Сделать админом", systemImage: "star") {
                                Task {
                                    await run("setAdmin", ["memberId": person.id, "admin": true, "rights": ChannelRights.standard.body])
                                }
                            }
                            Button("Передать канал", systemImage: "crown") { confirmTransfer = person }
                        }
                        Button("Удалить из канала", systemImage: "person.badge.minus", role: .destructive) {
                            Task { await run("removeMember", ["memberId": person.id]) }
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3)
                }
                .accessibilityLabel("Действия с подписчиком")
            }
        }
        .contentShape(Rectangle())
        .onTapGesture {
            if let username = person.username { app.chatPath.append(.profile(username)) }
        }
    }

    private func load(reset: Bool) async {
        guard !loading else { return }
        if !reset && people.count >= total { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await app.api.channelPeople(
                chatId, filter: filter.rawValue, offset: reset ? 0 : people.count, limit: Self.pageSize
            )
            people = reset ? page.members : people + page.members
            total = page.total
            error = nil
        } catch is CancellationError {
            return
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func run(_ action: String, _ extra: [String: Any]) async {
        do {
            try await app.api.chatAction(chatId, action: action, extra: extra)
            onChanged()
            await load(reset: true)
        } catch {
            app.notice = error.localizedDescription
        }
    }
}
