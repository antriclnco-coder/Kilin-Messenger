import Foundation
import Security

/// Токен сессии в Keychain. Доступен после первой разблокировки,
/// чтобы приложение могло отвечать на push и звонки на заблокированном экране.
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

    private static func save(_ token: String) {
        let data = Data(token.utf8)
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
        ]
        let status = SecItemUpdate(baseQuery() as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var insert = baseQuery()
            insert.merge(update) { _, new in new }
            SecItemAdd(insert as CFDictionary, nil)
        }
    }

    private static func delete() {
        SecItemDelete(baseQuery() as CFDictionary)
    }
}
