import UserNotifications
import Intents
import UIKit

/// Расширение уведомлений: превращает push о сообщении в communication
/// notification — с аватаркой отправителя и названием группы, как в iMessage.
/// Аватарки берёт из кэша чатов, который приложение кладёт в группу приложений.
final class NotificationService: UNNotificationServiceExtension {
    private var contentHandler: ((UNNotificationContent) -> Void)?
    private var bestAttempt: UNMutableNotificationContent?
    private let lock = NSLock()

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        self.contentHandler = contentHandler
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            finish(request.content)
            return
        }
        bestAttempt = content

        let info = content.userInfo
        guard let chatId = info["chatId"] as? String, !chatId.isEmpty else {
            finish(content)
            return
        }
        content.threadIdentifier = chatId
        // «Системные уведомления» — обычный баннер с иконкой приложения, без собеседника.
        if content.categoryIdentifier == "NOTICE" {
            finish(content)
            return
        }

        let senderName = (info["sender"] as? String) ?? content.title.replacingOccurrences(of: "@", with: "")
        let groupName = info["group"] as? String
        let chat = cachedChats()?.first { $0.id == chatId }

        let senderImage: INImage? = {
            // Kilin рисуется кодом — картинки аватара на сервере у него нет.
            if KilinAssistant.isKilin(senderName), let data = KilinAssistant.avatarPNG() {
                return INImage(imageData: data)
            }
            // В личном чате аватар чата — это аватар собеседника, у канала — сам канал.
            if let chat, chat.kind == .dm || chat.kind == .channel, let dataURL = chat.avatar, let data = DataURL.decode(dataURL) {
                return INImage(imageData: data)
            }
            return nil
        }()

        let sender = INPerson(
            personHandle: INPersonHandle(value: senderName, type: .unknown),
            nameComponents: nil,
            displayName: senderName == KilinAssistant.username ? KilinAssistant.displayName : senderName,
            image: senderImage,
            contactIdentifier: nil,
            customIdentifier: senderName
        )

        let intent = INSendMessageIntent(
            recipients: nil,
            outgoingMessageType: .outgoingMessageText,
            content: content.body,
            speakableGroupName: groupName.map { INSpeakableString(spokenPhrase: $0) },
            conversationIdentifier: chatId,
            serviceName: "Kilin",
            sender: sender,
            attachments: nil
        )
        if groupName != nil, let chat, let dataURL = chat.avatar, let data = DataURL.decode(dataURL) {
            intent.setImage(INImage(imageData: data), forParameterNamed: \.speakableGroupName)
        }

        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate { _ in
            do {
                let updated = try content.updating(from: intent)
                self.finish(updated)
            } catch {
                self.finish(content)
            }
        }
    }

    override func serviceExtensionTimeWillExpire() {
        if let bestAttempt { finish(bestAttempt) }
    }

    /// Отдать уведомление системе ровно один раз: donate и истечение времени
    /// приходят с разных потоков и могли вызвать обработчик дважды.
    private func finish(_ content: UNNotificationContent) {
        lock.lock()
        let handler = contentHandler
        contentHandler = nil
        lock.unlock()
        handler?(content)
    }

    private func cachedChats() -> [ChatSummary]? {
        let url = AppConfig.sharedContainer
            .appendingPathComponent("Cache", isDirectory: true)
            .appendingPathComponent("chats.json")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode([ChatSummary].self, from: data)
    }
}
