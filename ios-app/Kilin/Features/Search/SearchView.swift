import SwiftUI

/// Вкладка поиска (Tab role .search): люди на сервере и ваши чаты.
struct SearchView: View {
    @Environment(AppModel.self) private var app
    @State private var query = ""
    @State private var people: [UserSearchResult] = []
    @State private var searching = false

    private var matchingChats: [ChatSummary] {
        let text = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !text.isEmpty else { return [] }
        return app.chatList.chats.filter {
            $0.displayName.lowercased().contains(text) || ($0.lastMessage?.text.lowercased().contains(text) ?? false)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if query.isEmpty {
                    ContentUnavailableView(
                        "Поиск",
                        systemImage: "magnifyingglass",
                        description: Text("Найдите человека по имени или чат по названию и последним сообщениям.")
                    )
                    .listRowBackground(Color.clear)
                } else {
                    if !matchingChats.isEmpty {
                        Section("Чаты") {
                            ForEach(matchingChats) { chat in
                                Button {
                                    app.openChat(chat.id)
                                } label: {
                                    ChatRow(chat: chat)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    Section("Люди") {
                        if searching && people.isEmpty {
                            ProgressView()
                        } else if people.isEmpty {
                            Text(query.count < 2 ? "Введите хотя бы 2 символа" : "Никого не нашли")
                                .foregroundStyle(.secondary)
                        }
                        ForEach(people) { user in
                            Button {
                                Task { await app.startChat(with: user.username) }
                            } label: {
                                UserRow(user: user)
                            }
                            .buttonStyle(.plain)
                            .contextMenu {
                                Button("Профиль", systemImage: "person.crop.circle") {
                                    app.selectedTab = .chats
                                    app.chatPath = [.profile(user.username)]
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Поиск")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: "Имя или чат")
            .textInputAutocapitalization(.never)
            .task(id: query) { await search() }
        }
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard text.count >= 2 else {
            people = []
            return
        }
        searching = true
        defer { searching = false }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        people = (try? await app.api.searchUsers(text)) ?? []
    }
}
