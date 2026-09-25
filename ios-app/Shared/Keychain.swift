import Foundation
import Security

/// Токен сессии в Keychain. Доступен после первой разблокировки,
/// чтобы приложение могло отвечать на push и звонки на заблокированном экране.
/// Если есть группа приложений, токен лежит в её общей группе Keychain —
/// его видят расширения («Поделиться», виджет), им тоже нужен вход.
enum Keychain {
    private static let service = "app.kilin.session"
    private static let account = "session-token"

    static var sessionToken: String? {
        get { read() }
        set {
            if let newValue { save(newValue) } else { delete() }
        }
    }

    private static func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private static func read() -> String? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Запрос без группы находит запись в любой доступной группе — и старую
    /// (в личной группе приложения), и новую (в общей). Запись всегда
    /// пересоздаётся в общей, если она есть.
    private static func save(_ token: String) {
        SecItemDelete(baseQuery() as CFDictionary)
        var insert = baseQuery()
        insert[kSecValueData as String] = Data(token.utf8)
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
              let token = read()
        else { return }
        save(token)
        AppConfig.sharedDefaults.set(true, forKey: migrationKey)
    }

    private static let migrationKey = "kilin.keychainShared"

    private static func delete() {
        SecItemDelete(baseQuery() as CFDictionary)
    }
}
