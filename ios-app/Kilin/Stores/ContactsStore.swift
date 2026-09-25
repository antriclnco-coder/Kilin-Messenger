import Foundation

/// «Контакты»: список живёт на сервере, общий с веб-версией.
@MainActor
@Observable
final class ContactsStore {
    private(set) var contacts: [Contact] = []
    private(set) var loaded = false
    var error: String?

    private let api: APIClient

    init(api: APIClient) {
        self.api = api
    }

    func load() async {
        do {
            contacts = try await api.contacts()
            loaded = true
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    func contains(_ username: String) -> Bool {
        contacts.contains { $0.username == username }
    }

    /// Добавить по логину. Ошибку сервера пробрасываем — её покажет экран.
    @discardableResult
    func add(username: String) async throws -> Contact {
        let contact = try await api.addContact(username: username)
        insert(contact)
        return contact
    }

    /// Добавить по номеру: находятся только те, кто сам указал номер.
    @discardableResult
    func add(phone: String) async throws -> Contact {
        let contact = try await api.addContact(phone: phone)
        insert(contact)
        return contact
    }

    func remove(username: String) async throws {
        try await api.removeContact(username: username)
        contacts.removeAll { $0.username == username }
    }

    func reset() {
        contacts = []
        loaded = false
        error = nil
    }

    private func insert(_ contact: Contact) {
        contacts.removeAll { $0.username == contact.username }
        contacts.append(contact)
        contacts.sort { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
    }
}
