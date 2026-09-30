import SwiftUI
import CoreImage.CIFilterBuiltins

/// Профиль пользователя: шапка с градиентом из цвета аватарки, ряд быстрых
/// действий, карточка с данными и общие медиа из личного чата.
struct ProfileView: View {
    var username: String

    @Environment(AppModel.self) private var app
    @State private var profile: PublicProfile?
    @State private var isOwn = false
    @State private var error: String?
    @State private var reporting = false
    @State private var confirmBlock = false
    @State private var editing = false
    @State private var showingQR = false
    @State private var shared: [Message] = []
    @State private var tab: SharedTab = .media
    @State private var viewerMessage: Message?
    @State private var contactBusy = false

    private var dmChat: ChatSummary? {
        app.chatList.chats.first { $0.kind == .dm && $0.name == username }
    }
    private var isBlocked: Bool { app.blocked.contains(username) }
    private var isAssistant: Bool { username == KilinAssistant.username }
    private var style: AvatarStyle { profile?.style ?? .empty }
    private var profileLink: URL {
        AppConfig.serverURL.appending(path: "profile").appending(path: username)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                header
                if !isOwn { actions }
                infoCard
                if let error {
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .padding(.horizontal, 20)
                }
                if dmChat != nil { sharedSection }
            }
            .padding(.bottom, 24)
        }
        .background { headerBackground }
        .background(Color(.systemGroupedBackground))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if isOwn {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Изменить") { editing = true }
                }
            }
        }
        .navigationDestination(isPresented: $editing) { EditProfileView() }
        .task { await load() }
        .refreshable { await load() }
        .confirmationDialog(L("Заблокировать @%@?", "\(username)"), isPresented: $confirmBlock, titleVisibility: .visible) {
            Button("Заблокировать", role: .destructive) {
                Task { await app.setBlocked(username, true) }
            }
        }
        .sheet(isPresented: $reporting) {
            ReportView(chatId: dmChat?.id, messageId: nil, username: username)
                .environment(app)
                .presentationDetents([.medium])
        }
        .sheet(isPresented: $showingQR) {
            ProfileQRSheet(username: username, link: profileLink)
                .presentationDetents([.medium])
        }
        .fullScreenCover(item: $viewerMessage) { message in
            MediaViewer(message: message)
        }
    }

    // MARK: Шапка

    private var header: some View {
        VStack(spacing: 6) {
            AvatarView(
                name: profile?.displayName ?? username,
                style: style,
                size: 104,
                online: profile?.online == true && !isAssistant,
                assistant: isAssistant
            )
            .padding(.bottom, 8)

            HStack(spacing: 6) {
                Text(profile?.displayName ?? username)
                    .font(.title2.weight(.bold))
                    .lineLimit(1)
                if let emoji = profile?.emoji, profile?.avatar != nil {
                    Text(emoji).font(.title3)
                }
                if isAssistant { VerifiedBadge() }
                if profile?.isBot == true { BotTag() }
            }

            if profile?.isBot == true {
                Text("бот")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else if let profile, !isAssistant {
                Text(Formatters.presence(online: profile.online, lastSeenAt: profile.lastSeenAt, hidden: profile.lastSeenHidden))
                    .font(.subheadline)
                    .foregroundStyle(profile.online ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            } else if isAssistant {
                Text("ИИ-ассистент")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 8)
        .padding(.horizontal, 20)
    }

    /// Мягкий градиент из цвета аватарки под шапкой, уходящий в фон экрана.
    private var headerBackground: some View {
        VStack(spacing: 0) {
            headerFill
                .frame(height: 380)
                .mask(LinearGradient(colors: [.black, .black.opacity(0.6), .clear], startPoint: .top, endPoint: .bottom))
                .opacity(0.55)
            Spacer(minLength: 0)
        }
        .ignoresSafeArea(edges: .top)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var headerFill: some View {
        if let fill = Palette.background(for: style) {
            Rectangle().fill(fill)
        } else {
            Rectangle().fill(Palette.fallbackColor(for: username).gradient)
        }
    }

    // MARK: Действия

    private var actions: some View {
        GlassEffectContainer(spacing: 8) {
            HStack(spacing: 8) {
                actionButton(L("Написать"), systemImage: "bubble.left.fill") {
                    Task { await app.startChat(with: username) }
                }
                if !isAssistant && !isBlocked && profile?.isBot != true {
                    actionButton(L("Позвонить"), systemImage: "phone.fill") { call() }
                }
                if let dmChat {
                    actionButton(dmChat.muted ? L("Включить звук") : L("Выключить звук"), systemImage: dmChat.muted ? "bell.slash.fill" : "bell.fill") {
                        Task { await app.chatList.setMuted(dmChat.id, !dmChat.muted) }
                    }
                }
                if !isAssistant {
                    ShareLink(item: profileLink) {
                        actionLabel(L("Поделиться профилем"), systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
                }

                if !isAssistant {
                    Menu {
                        if let profile {
                            Button(
                                profile.isContact ? L("Удалить из контактов") : L("Добавить в контакты"),
                                systemImage: profile.isContact ? "person.crop.circle.badge.minus" : "person.crop.circle.badge.plus"
                            ) {
                                Task { await toggleContact() }
                            }
                            .disabled(contactBusy)
                        }
                        Button(isBlocked ? L("Разблокировать") : L("Заблокировать"), systemImage: "hand.raised.fill", role: isBlocked ? nil : .destructive) {
                            if isBlocked {
                                Task { await app.setBlocked(username, false) }
                            } else {
                                confirmBlock = true
                            }
                        }
                        Button("Пожаловаться", systemImage: "exclamationmark.bubble.fill", role: .destructive) {
                            reporting = true
                        }
                    } label: {
                        actionLabel(L("Ещё"), systemImage: "ellipsis")
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
                }
            }
        }
        .padding(.horizontal, 16)
    }

    private func actionButton(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            actionLabel(title, systemImage: systemImage)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 16))
    }

    /// Только значок: смысл понятен и без подписи. Подпись остаётся
    /// для VoiceOver и Voice Control.
    private func actionLabel(_ title: String, systemImage: String) -> some View {
        Image(systemName: systemImage)
            .font(.system(size: 20, weight: .medium))
            .foregroundStyle(.tint)
            .frame(maxWidth: .infinity, minHeight: 50)
            .contentShape(.rect)
            .accessibilityLabel(title)
    }

    /// Контакт добавляется сразу, при ошибке кнопка возвращается как была.
    private func toggleContact() async {
        guard var current = profile, !contactBusy else { return }
        contactBusy = true
        defer { contactBusy = false }
        let adding = !current.isContact
        current.isContact = adding
        profile = current
        do {
            if adding {
                try await app.contacts.add(username: username)
            } else {
                try await app.contacts.remove(username: username)
            }
            error = nil
        } catch {
            current.isContact = !adding
            profile = current
            self.error = error.localizedDescription
        }
    }

    private func call() {
        if let dmChat {
            app.call(dmChat)
            return
        }
        Task {
            await app.startChat(with: username)
            if let chat = app.chatList.chats.first(where: { $0.kind == .dm && $0.name == username }) {
                app.call(chat)
            }
        }
    }

    // MARK: Карточка с данными

    private var infoCard: some View {
        VStack(spacing: 0) {
            if let phone = profile?.phone, let callURL = URL(string: "tel:\(phone)") {
                infoRow(L("мобильный")) {
                    Link(PhoneCountry.display(phone), destination: callURL)
                        .foregroundStyle(.tint)
                        .monospacedDigit()
                }
                .contextMenu {
                    Button("Скопировать", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = phone
                    }
                }
                Divider().padding(.leading, 16)
            }
            if isAssistant {
                // Логин у Kilin служебный (support) — показывать его незачем.
                infoRow(L("что умеет")) {
                    Text("Отвечает на вопросы, помогает с текстами, учёбой и кодом, понимает фото и голосовые, подскажет, как пользоваться Kilin. Нейросеть может ошибаться — проверяйте важное.")
                }
            } else {
                infoRow(L("имя пользователя")) {
                    HStack {
                        Text("@\(username)").foregroundStyle(.tint)
                        Spacer()
                        Button("QR-код профиля", systemImage: "qrcode") { showingQR = true }
                            .labelStyle(.iconOnly)
                            .font(.title3)
                            .foregroundStyle(.tint)
                    }
                }
                .contextMenu {
                    Button("Скопировать", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = "@\(username)"
                    }
                }
            }

            if let bot = profile?.bot, profile?.isBot == true {
                if !bot.description.isEmpty {
                    Divider().padding(.leading, 16)
                    infoRow(L("что умеет")) { Text(bot.description) }
                }
                if !bot.commands.isEmpty {
                    Divider().padding(.leading, 16)
                    infoRow(L("команды")) {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(bot.commands) { command in
                                Text("/\(command.command) — \(command.description)")
                                    .font(.subheadline)
                            }
                        }
                    }
                }
            } else if let bio = profile?.bio, !bio.isEmpty, !isAssistant {
                Divider().padding(.leading, 16)
                infoRow(L("о себе")) { Text(bio) }
            }
            if let since = profile?.memberSince, !isAssistant {
                Divider().padding(.leading, 16)
                infoRow(L("в Kilin")) {
                    Text(L("с %@", Formatters.memberSinceDate(since)))
                }
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 22))
        .padding(.horizontal, 16)
    }

    private func infoRow<Value: View>(_ label: String, @ViewBuilder value: () -> Value) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            value()
                .font(.body)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .accessibilityElement(children: .combine)
    }

    // MARK: Общие медиа

    private var media: [Message] {
        shared.filter { $0.attachment?.kind == .image || $0.attachment?.kind == .video }
    }
    private var voices: [Message] {
        shared.filter { $0.attachment?.kind == .audio }
    }

    private var sharedSection: some View {
        VStack(spacing: 12) {
            tabs
            switch tab {
            case .media: mediaGrid
            case .voice: voiceList
            }
        }
    }

    private var tabs: some View {
        HStack(spacing: 4) {
            ForEach(SharedTab.allCases) { item in
                Button {
                    withAnimation(.snappy) { tab = item }
                } label: {
                    Text(item.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(tab == item ? .primary : .secondary)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                        .background {
                            if tab == item {
                                Capsule().fill(Color(.tertiarySystemFill))
                            }
                        }
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(tab == item ? .isSelected : [])
            }
        }
        .padding(4)
        .background(Color(.secondarySystemGroupedBackground), in: .capsule)
        .padding(.horizontal, 16)
    }

    @ViewBuilder
    private var mediaGrid: some View {
        if media.isEmpty {
            emptyState(L("Здесь появятся фото и видео из вашего чата"))
        } else {
            let columns = Array(repeating: GridItem(.flexible(), spacing: 2), count: 3)
            LazyVGrid(columns: columns, spacing: 2) {
                ForEach(media.reversed()) { message in
                    Button { viewerMessage = message } label: {
                        SharedMediaTile(message: message)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private var voiceList: some View {
        if voices.isEmpty {
            emptyState(L("Здесь появятся голосовые из вашего чата"))
        } else {
            SharedVoiceList(messages: voices.reversed())
                .padding(.horizontal, 16)
        }
    }

    private func emptyState(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 32)
            .padding(.horizontal, 24)
    }

    // MARK: Загрузка

    private func load() async {
        do {
            let response = try await app.api.profile(username: username)
            profile = response.profile
            isOwn = response.own
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        if let dmChat, let response = try? await app.api.messages(dmChat.id, markRead: false, limit: 300) {
            shared = response.messages.filter { $0.attachment != nil }
        }
    }
}

private enum SharedTab: String, CaseIterable, Identifiable {
    case media, voice
    var id: String { rawValue }
    var title: String {
        switch self {
        case .media: L("Медиа")
        case .voice: L("Голосовые")
        }
    }
}

/// Квадратное превью фото или видео в сетке профиля.
private struct SharedMediaTile: View {
    var message: Message
    @State private var image: UIImage?

    var body: some View {
        Color(.tertiarySystemFill)
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                }
            }
            .overlay(alignment: .bottomLeading) {
                if message.attachment?.kind == .video {
                    Image(systemName: "play.fill")
                        .font(.caption)
                        .foregroundStyle(.white)
                        .shadow(radius: 2)
                        .padding(6)
                }
            }
            .clipped()
            .contentShape(.rect)
            .accessibilityLabel(message.attachment?.label ?? L("Медиа"))
            .task(id: message.id) {
                if message.attachment?.kind == .video {
                    image = await MediaStore.shared.videoPoster(for: message)
                } else {
                    image = await MediaStore.shared.image(for: message)
                }
            }
    }
}

/// Голосовые из личного чата — в той же карточке, что и данные профиля.
private struct SharedVoiceList: View {
    var messages: [Message]
    @Environment(ThemeStore.self) private var themes

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                if index > 0 { Divider().padding(.leading, 16) }
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(message.isOwn ? L("Вы") : message.sender) · \(Formatters.dayTitle(Date(timeIntervalSince1970: message.timestamp / 1000)).lowercased())")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    VoiceMessageView(message: message, own: false, theme: themes.current)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 22))
    }
}

/// QR-код со ссылкой на профиль.
struct ProfileQRSheet: View {
    var username: String
    var link: URL

    var body: some View {
        VStack(spacing: 16) {
            if let image = Self.qrImage(for: link.absoluteString) {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 200, height: 200)
                    .padding(12)
                    .background(.white, in: .rect(cornerRadius: 20))
                    .accessibilityLabel(L("QR-код профиля @%@", "\(username)"))
            }
            Text("@\(username)")
                .font(.headline)
            ShareLink(item: link) {
                Label("Поделиться ссылкой", systemImage: "square.and.arrow.up")
            }
            .buttonStyle(.glassProminent)
        }
        .padding()
    }

    private static func qrImage(for text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
              let cgImage = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}
