import SwiftUI

/// Шаг регистрации «Как вас зовут»: имя (обязательно), фамилия (по желанию),
/// логин (обязательно) и номер телефона (по желанию). Аккаунты, созданные
/// до появления имён, проходят его один раз — с уже выбранным логином.
struct IdentityView: View {
    @Environment(AppModel.self) private var app

    @State private var firstName = ""
    @State private var lastName = ""
    @State private var username = ""
    @State private var phone = PhoneDraft()
    @State private var status: UsernameStatus = .idle
    @State private var busy = false
    @State private var error: String?
    @State private var errorCount = 0
    @FocusState private var focus: Field?

    enum Field: Hashable { case firstName, lastName, username, phone }

    private var normalized: String {
        username.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: "@", with: "")
    }

    private var cleanFirstName: String { PersonName.clean(firstName) }

    private var canSave: Bool {
        !cleanFirstName.isEmpty && status == .available && !phone.isIncomplete && !busy
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                header
                nameFields.staggeredAppear(1)
                usernameSection.staggeredAppear(2)
                phoneSection.staggeredAppear(3)
                errorLabel
                actions
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
            .animation(.snappy, value: error)
        }
        .scrollDismissesKeyboard(.interactively)
        .tint(.primary)
        .sensoryFeedback(trigger: status) { _, new in
            new == .available ? .success : nil
        }
        .sensoryFeedback(.error, trigger: errorCount)
        .task(id: normalized) { await check() }
        .onAppear(perform: prefill)
        .task {
            // Клавиатура — после того как экран «приземлился».
            try? await Task.sleep(for: .milliseconds(700))
            focus = .firstName
        }
    }

    // Тело разбито на части: одним выражением компилятор его не осиливает.

    private var header: some View {
        VStack(spacing: 24) {
            KilinLogo(size: 64)
                .padding(.top, 56)

            VStack(spacing: 10) {
                Text("Как вас зовут?")
                    .font(.largeTitle.weight(.bold))
                Text("Имя увидят собеседники в чатах. Фамилию и телефон можно не указывать.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .staggeredAppear(0)
        }
    }

    private var nameFields: some View {
        VStack(spacing: 10) {
            OnboardingField(systemImage: "person", focused: focus == .firstName) {
                TextField("Имя", text: limited($firstName))
                    .textContentType(.givenName)
                    .textInputAutocapitalization(.words)
                    .focused($focus, equals: .firstName)
                    .submitLabel(.next)
                    .onSubmit { focus = .lastName }
            }
            OnboardingField(systemImage: "person.text.rectangle", focused: focus == .lastName) {
                TextField("Фамилия (по желанию)", text: limited($lastName))
                    .textContentType(.familyName)
                    .textInputAutocapitalization(.words)
                    .focused($focus, equals: .lastName)
                    .submitLabel(.next)
                    .onSubmit { focus = .username }
            }
        }
    }

    private var usernameSection: some View {
        VStack(spacing: 8) {
            OnboardingField(systemImage: "at", focused: focus == .username, highlighted: status == .available) {
                TextField("логин", text: $username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textContentType(.username)
                    .focused($focus, equals: .username)
                    .submitLabel(.next)
                    .onSubmit { focus = .phone }
                UsernameStatusIcon(status: status)
            }
            .shake(errorCount)

            Text(usernameHint)
                .font(.footnote.weight(.medium))
                .foregroundStyle(usernameHintStyle)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 6)
                .contentTransition(.opacity)
        }
        .animation(.snappy, value: status)
    }

    private var phoneSection: some View {
        VStack(spacing: 8) {
            OnboardingField(systemImage: "phone", focused: focus == .phone) {
                PhoneInput(country: $phone.country, local: $phone.local, focus: $focus, field: Field.phone)
            }
            Text(phoneHint)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 6)
                .contentTransition(.numericText())
        }
    }

    @ViewBuilder
    private var errorLabel: some View {
        if let error {
            Label(error, systemImage: "exclamationmark.circle.fill")
                .font(.footnote.weight(.medium))
                .foregroundStyle(.red)
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    private var actions: some View {
        VStack(spacing: 24) {
            Button {
                Task { await save() }
            } label: {
                PrimaryButtonLabel(title: L("Продолжить"), busy: busy)
            }
            .buttonStyle(.glassProminent)
            .tint(.primary)
            .controlSize(.extraLarge)
            .disabled(!canSave)
            .animation(.snappy, value: canSave)
            .staggeredAppear(4)

            Button("Выйти") { Task { await app.logout() } }
                .buttonStyle(.glass)
                .staggeredAppear(5)
        }
    }

    /// Привязка к полю имени, которая не пускает длиннее `PersonName.maxLength`.
    private func limited(_ text: Binding<String>) -> Binding<String> {
        Binding(
            get: { text.wrappedValue },
            set: { text.wrappedValue = String($0.prefix(PersonName.maxLength)) }
        )
    }

    private var phoneHint: String {
        if phone.isIncomplete { return L("Осталось цифр: %@", "\(phone.missingDigits)") }
        return L("Номер увидят только те, кого вы добавите в контакты")
    }

    private var usernameHintStyle: Color {
        usernameHintIsError ? .red : .secondary
    }

    private var usernameHint: String {
        switch status {
        case .idle: L("По логину вас найдут. Латиница, цифры и _, от 3 до 20 символов.")
        case .checking: L("Проверяем…")
        case .available: L("@%@ свободен", "\(normalized)")
        case .taken(let reason): reason
        }
    }

    private var usernameHintIsError: Bool {
        if case .taken = status { return true }
        return false
    }

    /// Старый аккаунт: логин и что уже есть в профиле подставляем сами.
    private func prefill() {
        guard let me = app.me, firstName.isEmpty, username.isEmpty else { return }
        firstName = me.firstName
        lastName = me.lastName
        username = me.username ?? ""
        phone = PhoneDraft(phone: me.phone)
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
            // Пока шёл запрос, логин могли изменить — ответ уже не про него.
            guard !Task.isCancelled else { return }
            status = result.available ? .available : .taken(result.reason ?? L("Логин занят"))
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
            try await app.saveIdentity(
                username: normalized,
                firstName: cleanFirstName,
                lastName: PersonName.clean(lastName),
                phone: phone.phone
            )
            await app.push.requestAuthorization()
        } catch {
            self.error = error.localizedDescription
            errorCount += 1
        }
    }
}
