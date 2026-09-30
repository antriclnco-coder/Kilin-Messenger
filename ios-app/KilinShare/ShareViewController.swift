import SwiftUI
import UIKit
import UniformTypeIdentifiers

/*
  «Поделиться → Kilin»: из Safari, Фото и любых приложений. Показывает
  список чатов (сначала из кэша приложения, потом свежий с сервера),
  даёт дописать подпись и отправляет сам — приложение открывать не нужно.
  Токен входа берётся из общей группы Keychain (см. Keychain.swift).
*/

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel(context: extensionContext)
        let host = UIHostingController(rootView: ShareView(model: model))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.load() }
    }
}

@MainActor
@Observable
final class ShareModel {
    var chats: [ChatSummary] = []
    var text = ""
    var image: UIImage?
    var sending = false
    var failure: String?
    var sentTo: String?

    @ObservationIgnored let signedIn = Keychain.sessionToken != nil
    @ObservationIgnored private let api = APIClient()
    @ObservationIgnored private weak var context: NSExtensionContext?

    init(context: NSExtensionContext?) {
        self.context = context
        chats = Self.cachedChats()
    }

    private static func cachedChats() -> [ChatSummary] {
        let url = AppConfig.sharedContainer
            .appendingPathComponent("Cache", isDirectory: true)
            .appendingPathComponent("chats.json")
        guard let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([ChatSummary].self, from: data)) ?? []
    }

    func load() async {
        await readAttachments()
        guard signedIn else { return }
        if let fresh = try? await api.chats().chats { chats = fresh }
    }

    /// Текст, ссылка и первая картинка из того, чем поделились.
    private func readAttachments() async {
        let items = (context?.inputItems as? [NSExtensionItem]) ?? []
        var parts: [String] = []
        for item in items {
            if let content = item.attributedContentText?.string, !content.isEmpty { parts.append(content) }
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) as? URL,
                   !url.isFileURL {
                    parts.append(url.absoluteString)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier), image == nil {
                    let loaded = try? await provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil)
                    if let url = loaded as? URL, let data = try? Data(contentsOf: url) {
                        image = UIImage(data: data)
                    } else if let data = loaded as? Data {
                        image = UIImage(data: data)
                    } else if let picture = loaded as? UIImage {
                        image = picture
                    }
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let string = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) as? String {
                    parts.append(string)
                }
            }
        }
        // Одинаковые куски (заголовок и текст страницы) не повторяем.
        var seen = Set<String>()
        text = parts.filter { seen.insert($0).inserted }.joined(separator: "\n")
    }

    func send(to chat: ChatSummary) async {
        sending = true
        failure = nil
        defer { sending = false }
        do {
            let attachment = try image.map(Self.encode)
            let limit = chat.isAssistant ? KilinAssistant.maxPromptLength : Palette.maxMessageLength
            let caption = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
            guard !caption.isEmpty || attachment != nil else {
                failure = L("Нечего отправить")
                return
            }
            _ = try await api.sendMessage(
                chat.id, text: caption, replyTo: nil, attachment: attachment, clientId: UUID().uuidString
            )
            sentTo = chat.displayName
            try? await Task.sleep(for: .milliseconds(700))
            context?.completeRequest(returningItems: nil)
        } catch {
            failure = error.localizedDescription
        }
    }

    func cancel() {
        context?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    /// JPEG под лимит сервера: уменьшаем сторону и качество, пока не влезет.
    private static func encode(_ image: UIImage) throws -> OutgoingAttachment {
        var side: CGFloat = 1600
        var quality: CGFloat = 0.82
        while side >= 480 {
            let scale = min(1, side / max(image.size.width, image.size.height))
            let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
            let resized = UIGraphicsImageRenderer(size: size).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            if let data = resized.jpegData(compressionQuality: quality),
               DataURL.length(mime: "image/jpeg", byteCount: data.count) <= Palette.maxImageDataURL {
                return OutgoingAttachment(kind: .image, dataURL: DataURL.make(mime: "image/jpeg", data: data), name: "photo.jpg")
            }
            if quality > 0.55 { quality -= 0.12 } else { side *= 0.75 }
        }
        throw CocoaError(.fileWriteOutOfSpace, userInfo: [NSLocalizedDescriptionKey: L("Картинка слишком большая")])
    }
}

struct ShareView: View {
    @Bindable var model: ShareModel
    @State private var query = ""

    private var visible: [ChatSummary] {
        // Kilin — только после согласия в приложении (App Store 5.1.2(i)):
        // иначе через «Поделиться» переписка ушла бы нейросети без него.
        // В «Системные уведомления» писать нельзя.
        // В канал делятся только админы с правом публикации.
        let writable = model.chats.filter { !$0.isSystem && $0.canPost }
        let chats = AssistantConsent.isGiven ? writable : writable.filter { !$0.isAssistant }
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return chats }
        return chats.filter { $0.displayName.lowercased().contains(q) }
    }

    var body: some View {
        NavigationStack {
            Group {
                if !model.signedIn {
                    ContentUnavailableView(
                        L("Войдите в Kilin"),
                        systemImage: "person.crop.circle.badge.exclamationmark",
                        description: Text("Откройте приложение Kilin и войдите — потом сюда можно будет делиться.")
                    )
                } else if let name = model.sentTo {
                    ContentUnavailableView("Отправлено", systemImage: "checkmark.circle.fill", description: Text(L("В чат «%@»", "\(name)")))
                } else {
                    List {
                        Section {
                            if let image = model.image {
                                Image(uiImage: image)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(maxHeight: 160)
                                    .clipShape(.rect(cornerRadius: 12))
                            }
                            TextField("Подпись", text: $model.text, axis: .vertical)
                                .lineLimit(1...5)
                        }
                        if let failure = model.failure {
                            Section { Text(failure).foregroundStyle(.red) }
                        }
                        Section("Кому отправить") {
                            ForEach(visible) { chat in
                                Button {
                                    Task { await model.send(to: chat) }
                                } label: {
                                    HStack(spacing: 12) {
                                        ShareAvatar(chat: chat)
                                        Text(chat.displayName).foregroundStyle(.primary)
                                        Spacer()
                                    }
                                }
                                .disabled(model.sending)
                            }
                        }
                    }
                    .searchable(text: $query, prompt: L("Найти чат"))
                    .overlay {
                        if model.sending { ProgressView().controlSize(.large) }
                    }
                }
            }
            .navigationTitle("Kilin")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", role: .cancel) { model.cancel() }
                }
            }
        }
    }
}

/// Лёгкий аватар для расширения: фото, эмодзи или буква на цвете.
private struct ShareAvatar: View {
    var chat: ChatSummary

    var body: some View {
        ZStack {
            if let dataURL = chat.avatar, let image = DataURL.image(dataURL) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Circle().fill(Palette.background(for: chat.style) ?? AnyShapeStyle(Palette.fallbackColor(for: chat.name)))
                if let emoji = chat.isSaved ? Optional(Palette.savedEmoji) : chat.emoji {
                    Text(emoji).font(.body)
                } else {
                    Text(String(chat.displayName.prefix(1)).uppercased())
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                }
            }
        }
        .frame(width: 36, height: 36)
        .clipShape(Circle())
    }
}
