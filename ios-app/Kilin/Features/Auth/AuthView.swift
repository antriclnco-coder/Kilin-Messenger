import SwiftUI

struct AuthView: View {
    @Environment(AppModel.self) private var app

    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var errorCount = 0
    @State private var modeToggles = 0
    @State private var showServer = false
    @FocusState private var focus: Field?

    enum Field { case email, password }

    private var createAccount: Bool { app.signUpMode }

    private var canSubmit: Bool {
        email.contains("@") && password.count >= (createAccount ? 8 : 1) && !busy
    }

    /// Сколько символов пароля не хватает при регистрации (0 — хватает).
    private var missingPasswordChars: Int {
        createAccount && !password.isEmpty ? max(0, 8 - password.count) : 0
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                header
                form
                    .shake(errorCount)
                    .staggeredAppear(2)

                Button {
                    Task { await submit() }
                } label: {
                    PrimaryButtonLabel(title: createAccount ? "Создать аккаунт" : "Войти", busy: busy)
                }
                .buttonStyle(.glassProminent)
                .tint(.primary)
                .controlSize(.extraLarge)
                .disabled(!canSubmit)
                .animation(.snappy, value: canSubmit)
                .staggeredAppear(3)

                Button(createAccount ? "Уже есть аккаунт? Войти" : "Нет аккаунта? Зарегистрироваться") {
                    withAnimation(.spring(duration: 0.5, bounce: 0.25)) {
                        app.signUpMode.toggle()
                        error = nil
                    }
                    modeToggles += 1
                }
                .buttonStyle(.glass)
                .contentTransition(.interpolate)
                .staggeredAppear(4)
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .overlay(alignment: .topTrailing) {
            GlassIconButton(systemImage: "server.rack", label: "Сервер") { showServer = true }
                .padding(.trailing, 16)
                .padding(.top, 4)
        }
        .tint(.primary)
        .sensoryFeedback(.error, trigger: errorCount)
        .sensoryFeedback(.selection, trigger: modeToggles)
        .sheet(isPresented: $showServer) {
            ServerSettingsView()
                .presentationDetents([.medium])
        }
        .onAppear {
            if !AppConfig.isServerConfigured { showServer = true }
        }
    }

    private var header: some View {
        VStack(spacing: 14) {
            KilinLogo(size: 88, bounce: modeToggles)
            Text("Kilin")
                .font(.largeTitle.weight(.bold))
                .staggeredAppear(0)
            // Подзаголовок сменяется «выталкиванием» снизу.
            ZStack {
                Text(createAccount ? "Создайте аккаунт — это минута" : "Мессенджер для своих")
                    .id(createAccount)
                    .transition(.push(from: .bottom))
            }
            .font(.headline)
            .foregroundStyle(.secondary)
            .clipped()
            .staggeredAppear(1)
        }
        .padding(.top, 40)
    }

    private var form: some View {
        VStack(spacing: 12) {
            OnboardingField(systemImage: "envelope", focused: focus == .email) {
                TextField("Почта", text: $email)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($focus, equals: .email)
                    .submitLabel(.next)
                    .onSubmit { focus = .password }
            }

            OnboardingField(systemImage: "lock", focused: focus == .password) {
                SecureField(createAccount ? "Пароль (от 8 символов)" : "Пароль", text: $password)
                    .textContentType(createAccount ? .newPassword : .password)
                    .focused($focus, equals: .password)
                    .submitLabel(.go)
                    .onSubmit { Task { await submit() } }
            }

            if missingPasswordChars > 0 {
                Text("Ещё \(missingPasswordChars) \(Self.symbolsWord(missingPasswordChars))")
                    .font(.footnote.weight(.medium).monospacedDigit())
                    .foregroundStyle(.secondary)
                    .contentTransition(.numericText(countsDown: true))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 6)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }

            if let error {
                Label(error, systemImage: "exclamationmark.circle.fill")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .symbolEffect(.bounce, value: errorCount)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.snappy, value: missingPasswordChars)
        .animation(.snappy, value: error)
    }

    private static func symbolsWord(_ count: Int) -> String {
        let mod10 = count % 10, mod100 = count % 100
        if mod10 == 1 && mod100 != 11 { return "символ" }
        if (2...4).contains(mod10) && !(12...14).contains(mod100) { return "символа" }
        return "символов"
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
            errorCount += 1
        }
    }
}

struct ServerSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var address = AppConfig.isServerConfigured ? AppConfig.serverURL.absoluteString : ""
    @State private var error: String?
    @State private var checking = false
    /// Проверка не прошла — второе нажатие «Готово» сохраняет адрес как есть.
    @State private var failedAddress: URL?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://kilin.example.com", text: $address)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onChange(of: address) { _, _ in
                            error = nil
                            failedAddress = nil
                        }
                } header: {
                    Text("Адрес сервера Kilin")
                } footer: {
                    Text(footerText)
                        .foregroundStyle(error == nil ? Color.secondary : Color.red)
                }

                if failedAddress != nil {
                    Section {
                        Button("Сохранить без проверки", action: saveUnchecked)
                    }
                }
            }
            .navigationTitle("Сервер")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if checking {
                        ProgressView()
                    } else {
                        Button("Готово", systemImage: "checkmark") {
                            Task { await save() }
                        }
                    }
                }
            }
        }
        .tint(.primary)
    }

    private var footerText: String {
        if checking { return "Проверяем адрес…" }
        return error ?? "Тот же адрес, что у веб-версии, например https://kilin.vercel.app. Его можно задать заранее в Config/Kilin.xcconfig."
    }

    private func save() async {
        guard let url = APIClient.normalizeServerAddress(address) else {
            error = "Введите адрес вида https://example.com"
            return
        }
        address = url.absoluteString
        checking = true
        let problem = await APIClient.probeServer(url)
        checking = false
        if let problem {
            error = problem
            failedAddress = url
            return
        }
        AppConfig.serverURL = url
        dismiss()
    }

    private func saveUnchecked() {
        guard let failedAddress else { return }
        AppConfig.serverURL = failedAddress
        dismiss()
    }
}

struct UsernameView: View {
    @Environment(AppModel.self) private var app

    @State private var username = ""
    @State private var status: Status = .idle
    @State private var busy = false
    @State private var error: String?
    @State private var errorCount = 0
    @FocusState private var focused: Bool

    enum Status: Equatable {
        case idle, checking, available, taken(String)
    }

    private var normalized: String {
        username.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "@", with: "")
    }

    private var canSave: Bool { status == .available && !busy }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                KilinLogo(size: 64)
                    .padding(.top, 56)

                VStack(spacing: 10) {
                    Text("Выберите имя")
                        .font(.largeTitle.weight(.bold))
                    Text("По нему вас найдут в Kilin. Латиница, цифры и _, от 3 до 20 символов.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .staggeredAppear(0)

                VStack(spacing: 10) {
                    OnboardingField(systemImage: "at", focused: focused, highlighted: status == .available) {
                        TextField("username", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .textContentType(.username)
                            .focused($focused)
                            .submitLabel(.continue)
                            .onSubmit { Task { await save() } }
                        statusIcon
                    }
                    .shake(errorCount)

                    Group {
                        if case .taken(let reason) = status {
                            Text(reason)
                        } else if let error {
                            Text(error)
                        } else if status == .available {
                            Text("@\(normalized) свободно")
                        }
                    }
                    .font(.footnote.weight(.medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 6)
                    .transition(.move(edge: .top).combined(with: .opacity))
                }
                .animation(.snappy, value: status)
                .animation(.snappy, value: error)
                .staggeredAppear(1)

                Button {
                    Task { await save() }
                } label: {
                    PrimaryButtonLabel(title: "Продолжить", busy: busy)
                }
                .buttonStyle(.glassProminent)
                .tint(.primary)
                .controlSize(.extraLarge)
                .disabled(!canSave)
                .animation(.snappy, value: canSave)
                .staggeredAppear(2)

                Button("Выйти") { Task { await app.logout() } }
                    .buttonStyle(.glass)
                    .staggeredAppear(3)
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .tint(.primary)
        .sensoryFeedback(trigger: status) { _, new in
            new == .available ? .success : nil
        }
        .sensoryFeedback(.error, trigger: errorCount)
        .task(id: normalized) { await check() }
        .task {
            // Клавиатура — после того как экран «приземлился».
            try? await Task.sleep(for: .milliseconds(700))
            focused = true
        }
    }

    /// Крутилка → галочка или крестик; значки сменяют друг друга с «прыжком».
    private var statusIcon: some View {
        ZStack {
            switch status {
            case .checking:
                ProgressView()
                    .transition(.scale.combined(with: .opacity))
            case .available, .taken:
                Image(systemName: status == .available ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .foregroundStyle(status == .available ? Color.primary : Color.secondary)
                    .contentTransition(.symbolEffect(.replace))
                    .symbolEffect(.bounce, value: status)
                    .transition(.scale.combined(with: .opacity))
            case .idle:
                EmptyView()
            }
        }
        .frame(width: 24, height: 24)
        .animation(.spring(duration: 0.4, bounce: 0.45), value: status)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(statusLabel)
    }

    private var statusLabel: String {
        switch status {
        case .idle: ""
        case .checking: "Проверяем имя"
        case .available: "Имя свободно"
        case .taken(let reason): reason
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
        guard canSave else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await app.chooseUsername(normalized)
            await app.push.requestAuthorization()
        } catch {
            self.error = error.localizedDescription
            errorCount += 1
        }
    }
}
