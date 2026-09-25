import SwiftUI

struct AuthView: View {
    @Environment(AppModel.self) private var app

    @State private var createAccount = false
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var showServer = false
    @FocusState private var focus: Field?

    enum Field { case email, password }

    private var canSubmit: Bool {
        email.contains("@") && password.count >= (createAccount ? 8 : 1) && !busy
    }

    var body: some View {
        NavigationStack {
            ZStack {
                KilinBackdrop()

                ScrollView {
                    VStack(spacing: 28) {
                        header
                        form
                        Button {
                            Task { await submit() }
                        } label: {
                            Group {
                                if busy {
                                    ProgressView()
                                } else {
                                    Text(createAccount ? "Создать аккаунт" : "Войти")
                                        .fontWeight(.semibold)
                                }
                            }
                            .foregroundStyle(Color(.systemBackground))
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)
                        .tint(.primary)
                        .controlSize(.extraLarge)
                        .disabled(!canSubmit)

                        Button(createAccount ? "Уже есть аккаунт? Войти" : "Нет аккаунта? Зарегистрироваться") {
                            withAnimation(.snappy) {
                                createAccount.toggle()
                                error = nil
                            }
                        }
                        .buttonStyle(.glass)
                    }
                    .padding(24)
                    .frame(maxWidth: 480)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Сервер", systemImage: "server.rack") { showServer = true }
                }
            }
            .sheet(isPresented: $showServer) {
                ServerSettingsView()
                    .presentationDetents([.medium])
            }
            .onAppear {
                if !AppConfig.isServerConfigured { showServer = true }
            }
        }
        .tint(.primary)
    }

    private var header: some View {
        VStack(spacing: 14) {
            Image(systemName: "bubble.left.and.bubble.right.fill")
                .font(.system(size: 44, weight: .semibold))
                .foregroundStyle(Color(.systemBackground))
                .frame(width: 88, height: 88)
                .glassEffect(.regular.tint(.primary), in: .rect(cornerRadius: 24))
                .accessibilityHidden(true)
            Text("Kilin")
                .font(.largeTitle.weight(.bold))
            Text(createAccount ? "Создайте аккаунт — это минута" : "Мессенджер для своих")
                .font(.headline)
                .foregroundStyle(.secondary)
        }
        .padding(.top, 40)
    }

    private var form: some View {
        VStack(spacing: 12) {
            TextField("Почта", text: $email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focus, equals: .email)
                .submitLabel(.next)
                .onSubmit { focus = .password }
                .padding(16)
                .background(.background.opacity(0.8), in: .rect(cornerRadius: 16))

            SecureField(createAccount ? "Пароль (от 8 символов)" : "Пароль", text: $password)
                .textContentType(createAccount ? .newPassword : .password)
                .focused($focus, equals: .password)
                .submitLabel(.go)
                .onSubmit { Task { await submit() } }
                .padding(16)
                .background(.background.opacity(0.8), in: .rect(cornerRadius: 16))

            if let error {
                Label(error, systemImage: "exclamationmark.circle.fill")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity)
            }
        }
    }

    private func submit() async {
        guard canSubmit else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await app.signIn(
                email: email.trimmingCharacters(in: .whitespaces),
                password: password,
                createAccount: createAccount
            )
        } catch {
            withAnimation { self.error = error.localizedDescription }
        }
    }
}

struct ServerSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var address = AppConfig.isServerConfigured ? AppConfig.serverURL.absoluteString : ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://kilin.example.com", text: $address)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Адрес сервера Kilin")
                } footer: {
                    Text(error ?? "Тот же адрес, что у веб-версии. Его можно задать заранее в Config/Kilin.xcconfig.")
                        .foregroundStyle(error == nil ? Color.secondary : Color.primary)
                }
            }
            .navigationTitle("Сервер")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово", systemImage: "checkmark") { save() }
                }
            }
        }
        .tint(.primary)
    }

    private func save() {
        var text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty, !text.hasPrefix("http") { text = "https://" + text }
        guard let url = URL(string: text), url.host != nil else {
            error = "Введите адрес вида https://example.com"
            return
        }
        AppConfig.serverURL = url
        dismiss()
    }
}

struct UsernameView: View {
    @Environment(AppModel.self) private var app

    @State private var username = ""
    @State private var status: Status = .idle
    @State private var busy = false
    @State private var error: String?

    enum Status: Equatable {
        case idle, checking, available, taken(String)
    }

    private var normalized: String {
        username.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "@", with: "")
    }

    var body: some View {
        ZStack {
            KilinBackdrop()
            VStack(spacing: 24) {
                VStack(spacing: 10) {
                    Text("Выберите имя")
                        .font(.largeTitle.weight(.bold))
                    Text("По нему вас найдут в Kilin. Латиница, цифры и _, от 3 до 20 символов.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                HStack {
                    Text("@").foregroundStyle(.secondary)
                    TextField("username", text: $username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textContentType(.username)
                    statusIcon
                }
                .padding(16)
                .background(.background.opacity(0.8), in: .rect(cornerRadius: 16))

                if case .taken(let reason) = status {
                    Text(reason).font(.footnote.weight(.medium))
                }
                if let error {
                    Text(error).font(.footnote.weight(.medium))
                }

                Button {
                    Task { await save() }
                } label: {
                    Group {
                        if busy { ProgressView() } else { Text("Продолжить").fontWeight(.semibold) }
                    }
                    .foregroundStyle(Color(.systemBackground))
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .tint(.primary)
                .controlSize(.extraLarge)
                .disabled(status != .available || busy)

                Button("Выйти") { Task { await app.logout() } }
                    .buttonStyle(.glass)
            }
            .padding(24)
            .frame(maxWidth: 480)
        }
        .tint(.primary)
        .task(id: normalized) { await check() }
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch status {
        case .checking: ProgressView()
        case .available: Image(systemName: "checkmark.circle.fill").foregroundStyle(.primary)
        case .taken: Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
        case .idle: EmptyView()
        }
    }

    private func check() async {
        let name = normalized
        guard name.count >= 3 else {
            status = .idle
            return
        }
        status = .checking
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        do {
            let result = try await app.api.usernameAvailable(name)
            // Пока шёл запрос, имя могли изменить — ответ уже не про него.
            guard !Task.isCancelled else { return }
            status = result.available ? .available : .taken(result.reason ?? "Имя занято")
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled else { return }
            status = .taken(error.localizedDescription)
        }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await app.chooseUsername(normalized)
            await app.push.requestAuthorization()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
