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
