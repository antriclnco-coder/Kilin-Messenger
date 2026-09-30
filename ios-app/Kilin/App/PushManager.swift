import UIKit
import UserNotifications
import PushKit

/// Уведомления: APNs для сообщений, PushKit (VoIP) для входящих звонков,
/// действия «Ответить» и «Прочитано» прямо из уведомления.
@MainActor
@Observable
final class PushManager: NSObject {
    private let api: APIClient
    @ObservationIgnored weak var calls: CallManager?
    @ObservationIgnored var onOpenChat: ((String) -> Void)?

    /// Открытый сейчас чат: баннеры о нём не показываем.
    var activeChatId: String?
    private(set) var authorization: UNAuthorizationStatus = .notDetermined

    @ObservationIgnored private var voipRegistry: PKPushRegistry?
    private let tokenKey = "kilin.push.alertToken"
    private let voipKey = "kilin.push.voipToken"

    init(api: APIClient) {
        self.api = api
    }

    func setUp() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let reply = UNTextInputNotificationAction(
            identifier: "REPLY",
            title: L("Ответить"),
            options: [],
            textInputButtonTitle: L("Отправить"),
            textInputPlaceholder: L("Сообщение")
        )
        let read = UNNotificationAction(identifier: "READ", title: L("Прочитано"), options: [])
        let message = UNNotificationCategory(
            identifier: "MESSAGE",
            actions: [reply, read],
            intentIdentifiers: ["INSendMessageIntent"],
            options: []
        )
        let call = UNNotificationCategory(identifier: "CALL", actions: [], intentIdentifiers: [], options: [])
        // «Системные уведомления»: ответить туда нельзя, только отметить прочитанным.
        let notice = UNNotificationCategory(identifier: "NOTICE", actions: [read], intentIdentifiers: [], options: [])
        center.setNotificationCategories([message, call, notice])

        let registry = PKPushRegistry(queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
        voipRegistry = registry
    }

    // MARK: Разрешение и токены

    /// Запрос разрешения (после онбординга, с пояснением на экране).
    @discardableResult
    func requestAuthorization() async -> Bool {
        let granted = (try? await UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .badge, .sound])) ?? false
        await refreshAuthorization()
        if granted { UIApplication.shared.registerForRemoteNotifications() }
        return granted
    }

    func refreshAuthorization() async {
        authorization = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    func registerIfAllowed() async {
        await refreshAuthorization()
        if authorization == .authorized || authorization == .provisional || authorization == .ephemeral {
            UIApplication.shared.registerForRemoteNotifications()
        }
        if let voip = AppConfig.sharedDefaults.string(forKey: voipKey) {
            try? await api.registerPushToken(voip, kind: "voip")
        }
    }

    func didRegister(deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        AppConfig.sharedDefaults.set(hex, forKey: tokenKey)
        guard Keychain.sessionToken != nil else { return }
        let api = self.api
        Task { try? await api.registerPushToken(hex, kind: "alert") }
    }

    fileprivate func didUpdateVoIP(token: Data) {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        AppConfig.sharedDefaults.set(hex, forKey: voipKey)
        guard Keychain.sessionToken != nil else { return }
        let api = self.api
        Task { try? await api.registerPushToken(hex, kind: "voip") }
    }

    /// При выходе — токены больше не принадлежат этому аккаунту.
    func unregister() async {
        for key in [tokenKey, voipKey] {
            if let token = AppConfig.sharedDefaults.string(forKey: key) {
                await api.unregisterPushToken(token)
            }
        }
    }

    // MARK: Действия из уведомлений

    fileprivate func handle(response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        guard let chatId = info["chatId"] as? String else { return }
        switch response.actionIdentifier {
        case "REPLY":
            guard let text = (response as? UNTextInputNotificationResponse)?.userText
                .trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
            _ = try? await api.sendMessage(chatId, text: text, replyTo: nil, attachment: nil)
        case "READ":
            _ = try? await api.messages(chatId, markRead: true, limit: 1)
        case UNNotificationDefaultActionIdentifier:
            onOpenChat?(chatId)
        default:
            break
        }
    }
}

extension PushManager: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let chatId = notification.request.content.userInfo["chatId"] as? String
        Task { @MainActor in
            if let chatId, chatId == self.activeChatId {
                completionHandler([])
            } else {
                completionHandler([.banner, .list, .sound])
            }
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        Task { @MainActor in
            await self.handle(response: response)
            completionHandler()
        }
    }
}

extension PushManager: PKPushRegistryDelegate {
    nonisolated func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        let token = pushCredentials.token
        MainActor.assumeIsolated { self.didUpdateVoIP(token: token) }
    }

    nonisolated func pushRegistry(
        _ registry: PKPushRegistry,
        didReceiveIncomingPushWith payload: PKPushPayload,
        for type: PKPushType,
        completion: @escaping () -> Void
    ) {
        let dictionary = payload.dictionaryPayload
        MainActor.assumeIsolated {
            if let calls = self.calls {
                calls.handleVoIPPush(dictionary, completion: completion)
            } else {
                completion()
            }
        }
    }

    nonisolated func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        MainActor.assumeIsolated {
            AppConfig.sharedDefaults.removeObject(forKey: self.voipKey)
        }
    }
}
