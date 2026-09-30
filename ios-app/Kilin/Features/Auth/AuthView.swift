import SwiftUI

struct AuthView: View {
    @Environment(AppModel.self) private var app

    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var errorCount = 0
    @State private var modeToggles = 0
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
                    PrimaryButtonLabel(title: createAccount ? L("Создать аккаунт") : L("Войти"), busy: busy)
                }
                .buttonStyle(.glassProminent)
                .tint(.primary)
                .controlSize(.extraLarge)
                .disabled(!canSubmit)
                .animation(.snappy, value: canSubmit)
                .staggeredAppear(3)

                Button(createAccount ? L("Уже есть аккаунт? Войти") : L("Нет аккаунта? Зарегистрироваться")) {
                    withAnimation(.spring(duration: 0.5, bounce: 0.25)) {
                        app.signUpMode.toggle()
                        error = nil
                    }
                    modeToggles += 1
                }
                .buttonStyle(.glass)
                .contentTransition(.interpolate)
                .staggeredAppear(4)

                savedAccounts
                    .staggeredAppear(5)
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .overlay(alignment: .topLeading) {
            if app.addingAccount {
                Button("Отмена") {
                    Task { await app.cancelAddingAccount() }
                }
                .buttonStyle(.glass)
                .disabled(busy)
                .padding(.horizontal, 16)
                .padding(.top, 8)
            }
        }
        .tint(.primary)
        .sensoryFeedback(.error, trigger: errorCount)
        .sensoryFeedback(.selection, trigger: modeToggles)
    }

    /// Аккаунты, уже сохранённые на устройстве (кроме режима добавления,
    /// где выход — «Отмена»): войти в них можно без пароля.
    @ViewBuilder
    private var savedAccounts: some View {
        if !app.addingAccount, !app.accounts.isEmpty {
            VStack(spacing: 8) {
                ForEach(app.accounts) { account in
                    Button {
                        Task { await app.resume(account) }
                    } label: {
                        HStack(spacing: 10) {
                            AvatarView(name: account.displayName, style: account.style, size: 28)
                            Text(L("Продолжить как %@", account.username.isEmpty ? account.displayName : "@" + account.username))
                                .lineLimit(1)
                        }
                    }
                    .buttonStyle(.glass)
                    .disabled(busy)
                }
            }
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
                Text(createAccount ? L("Создайте аккаунт — это минута") : L("Мессенджер для своих"))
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
                SecureField(createAccount ? L("Пароль (от 8 символов)") : L("Пароль"), text: $password)
                    .textContentType(createAccount ? .newPassword : .password)
                    .focused($focus, equals: .password)
                    .submitLabel(.go)
                    .onSubmit { Task { await submit() } }
            }

            if missingPasswordChars > 0 {
                Text(Lp("Ещё %lld символов", missingPasswordChars))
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
