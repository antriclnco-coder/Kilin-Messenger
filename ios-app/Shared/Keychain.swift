import Foundation
import Security

/// Токен сессии в Keychain. Доступен после первой разблокировки,
/// чтобы приложение могло отвечать на push и звонки на заблокированном экране.
/// Если есть группа приложений, токен лежит в её общей группе Keychain —
/// его видят расширения («Поделиться», виджет), им тоже нужен вход.
/// `sessionToken` — всегда токен активного аккаунта; сохранённые аккаунты
/// для переключения (не больше `SavedAccount.limit`) — в `savedAccounts`.
enum Keychain {
    private static let service = "app.kilin.session"
    private static let sessionAccount = "session-token"
    private static let accountsAccount = "saved-accounts"

    static var sessionToken: String? {
        get { read(sessionAccount).map { String(decoding: $0, as: UTF8.self) } }
        set {
            if let newValue { save(Data(newValue.utf8), as: sessionAccount) } else { delete(sessionAccount) }
        }
    }

    /// Аккаунты на этом устройстве, между которыми можно переключаться.
    /// В Keychain — токены и имена; фото (data-URL, бывает большим) —
    /// в UserDefaults приложения: оно не секретное.
    static var savedAccounts: [SavedAccount] {
        get {
            guard let data = read(accountsAccount),
                  var list = try? JSONDecoder().decode([SavedAccount].self, from: data)
            else { return [] }
            let avatars = UserDefaults.standard.dictionary(forKey: avatarsKey) as? [String: String] ?? [:]
            for index in list.indices {
                list[index].style.avatar = avatars[list[index].username]
            }
            return list
        }
        set {
            var avatars: [String: String] = [:]
            var stripped = newValue
            for index in stripped.indices {
                // Ключ — имя пользователя, не токен: UserDefaults не для секретов.
                if !stripped[index].username.isEmpty {
                    avatars[stripped[index].username] = stripped[index].style.avatar
                }
                stripped[index].style.avatar = nil
            }
            UserDefaults.standard.set(avatars, forKey: avatarsKey)
            if stripped.isEmpty {
                delete(accountsAccount)
            } else if let data = try? JSONEncoder().encode(stripped) {
                save(data, as: accountsAccount)
            }
        }
    }

    private static let avatarsKey = "kilin.accountAvatars"

    private static func baseQuery(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private static func read(_ account: String) -> Data? {
        var query = baseQuery(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    /// Запрос без группы находит запись в любой доступной группе — и старую
    /// (в личной группе приложения), и новую (в общей). Запись всегда
    /// пересоздаётся в общей, если она есть.
    private static func save(_ data: Data, as account: String) {
        SecItemDelete(baseQuery(account) as CFDictionary)
        var insert = baseQuery(account)
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        if let group = AppConfig.appGroup {
            insert[kSecAttrAccessGroup as String] = group
        }
        let status = SecItemAdd(insert as CFDictionary, nil)
        if status != errSecSuccess, insert[kSecAttrAccessGroup as String] != nil {
            // Группа не подписана в правах (сборка без неё) — храним как раньше.
            insert[kSecAttrAccessGroup as String] = nil
            SecItemAdd(insert as CFDictionary, nil)
        }
    }

    /// Токен, сохранённый старой версией в личной группе, переносим в общую.
    static func migrateToSharedGroupIfNeeded() {
        guard AppConfig.appGroup != nil,
              !AppConfig.sharedDefaults.bool(forKey: migrationKey),
              let token = read(sessionAccount)
        else { return }
        save(token, as: sessionAccount)
        AppConfig.sharedDefaults.set(true, forKey: migrationKey)
    }

    private static let migrationKey = "kilin.keychainShared"

    private static func delete(_ account: String) {
        SecItemDelete(baseQuery(account) as CFDictionary)
    }
}

/// Аккаунт, в который уже входили на этом устройстве: токен и то,
/// что нужно показать в списке аккаунтов без запроса к серверу.
struct SavedAccount: Codable, Hashable, Identifiable {
    /// Больше двух аккаунтов на устройстве не держим.
    static let limit = 2

    var token: String
    var username: String
    var fullName: String?
    var style: AvatarStyle

    var id: String { token }
    var displayName: String { fullName ?? (username.isEmpty ? L("Новый аккаунт") : username) }
}
