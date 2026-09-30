import SwiftUI

/// «Контакты»: люди, которых вы добавили по номеру или логину.
/// Нажатие открывает профиль, свайп — написать или удалить.
struct ContactsView: View {
    @Environment(AppModel.self) private var app
    @Environment(ThemeStore.self) private var themes
    @State private var adding = false
    @State private var query = ""
    @State private var removeError: String?

    private var store: ContactsStore { app.contacts }

    private var filtered: [Contact] {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return store.contacts }
        let digits = text.filter(\.isNumber)
        return store.contacts.filter { contact in
            contact.displayName.localizedStandardContains(text)
                || contact.username.localizedStandardContains(text)
                || (!digits.isEmpty && (contact.phone?.contains(digits) ?? false))
        }
    }

    var body: some View {
        List {
            if let message = removeError ?? (store.contacts.isEmpty ? store.error : nil) {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            ForEach(filtered) { contact in
                NavigationLink {
                    ProfileView(username: contact.username)
                } label: {
                    ContactRow(contact: contact)
                }
                .swipeActions(edge: .trailing) {
                    Button("Удалить", systemImage: "trash", role: .destructive) {
                        Task { await remove(contact) }
                    }
                }
                .swipeActions(edge: .leading) {
                    Button("Написать", systemImage: "bubble.left.fill") {
                        Task { await app.startChat(with: contact.username) }
                    }
                    .tint(themes.current.accentColor)
                }
            }
        }
        .overlay {
            if store.loaded && store.contacts.isEmpty {
                ContentUnavailableView {
                    Label("Контактов пока нет", systemImage: "person.crop.circle.badge.plus")
                } description: {
                    Text("Добавьте человека по номеру телефона или логину — он появится здесь.")
                } actions: {
                    Button("Добавить контакт") { adding = true }
                        .buttonStyle(.glassProminent)
                }
            } else if !store.loaded && store.error == nil {
                ProgressView()
            } else if !query.isEmpty && filtered.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
        .listStyle(.plain)
        .navigationTitle("Контакты")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Имя, логин или номер"))
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Добавить контакт", systemImage: "plus") { adding = true }
            }
        }
        .sheet(isPresented: $adding) {
            AddContactView()
                .presentationDetents([.medium, .large])
        }
        .task { await store.load() }
        .refreshable { await store.load() }
    }

    private func remove(_ contact: Contact) async {
        do {
            try await store.remove(username: contact.username)
            removeError = nil
        } catch {
            removeError = error.localizedDescription
        }
    }
}
