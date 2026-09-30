import SwiftUI

/// Добавить контакт по номеру телефона или логину.
struct AddContactView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    @State private var method: Method = .phone
    @State private var phone = PhoneDraft()
    @State private var username = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focus: Method?

    enum Method: String, CaseIterable, Identifiable, Hashable {
        case phone, username

        var id: String { rawValue }
        var title: String { self == .phone ? L("По номеру") : L("По логину") }
    }

    private var normalizedUsername: String {
        username.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "@", with: "")
    }

    private var canAdd: Bool {
        guard !busy else { return false }
        switch method {
        case .phone: return phone.phone != nil
        case .username: return normalizedUsername.count >= 3
        }
    }

    private var phoneHint: String {
        if phone.isIncomplete { return L("Осталось цифр: %@", "\(phone.missingDigits)") }
        return L("Найдётся, если человек указал этот номер в своём профиле.")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Как найти", selection: $method) {
                        ForEach(Method.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }

                Section {
                    switch method {
                    case .phone:
                        PhoneInput(country: $phone.country, local: $phone.local, focus: $focus, field: .phone)
                    case .username:
                        HStack(spacing: 4) {
                            Text("@").foregroundStyle(.secondary)
                            TextField("логин", text: $username)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .focused($focus, equals: .username)
                                .submitLabel(.done)
                                .onSubmit { Task { await add() } }
                        }
                    }
                } footer: {
                    if let error {
                        Text(error).foregroundStyle(.red)
                    } else if method == .phone {
                        Text(phoneHint)
                    }
                }
            }
            .navigationTitle("Новый контакт")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button("Добавить", systemImage: "checkmark") { Task { await add() } }
                            .disabled(!canAdd)
                    }
                }
            }
            .onChange(of: method) { _, value in
                error = nil
                focus = value
            }
            .onChange(of: phone) { _, _ in error = nil }
            .onChange(of: username) { _, _ in error = nil }
            .task {
                try? await Task.sleep(for: .milliseconds(400))
                focus = method
            }
            .sensoryFeedback(.error, trigger: error) { _, new in new != nil }
        }
    }

    private func add() async {
        guard canAdd else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            switch method {
            case .phone:
                guard let number = phone.phone else { return }
                try await app.contacts.add(phone: number)
            case .username:
                try await app.contacts.add(username: normalizedUsername)
            }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
