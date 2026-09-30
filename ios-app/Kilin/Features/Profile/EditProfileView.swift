import SwiftUI

/// Черновик профиля: имя, номер, аватар и «о себе» правятся локально
/// и уходят на сервер одним запросом.
@MainActor
@Observable
final class ProfileDraft {
    var firstName = ""
    var lastName = ""
    var phone = PhoneDraft()
    var style: AvatarStyle = .empty
    var bio = ""
    var busy = false
    var error: String?

    private var original: Snapshot = Snapshot()

    private struct Snapshot: Equatable {
        var firstName = ""
        var lastName = ""
        var phone = PhoneDraft()
        var style: AvatarStyle = .empty
        var bio = ""
    }

    private var current: Snapshot {
        Snapshot(firstName: firstName, lastName: lastName, phone: phone, style: style, bio: bio)
    }

    func load(from profile: MyProfile?) {
        firstName = profile?.firstName ?? ""
        lastName = profile?.lastName ?? ""
        phone = PhoneDraft(phone: profile?.phone)
        style = profile?.style ?? .empty
        bio = profile?.bio ?? ""
        original = current
    }

    var hasChanges: Bool { current != original }
    var canSave: Bool { hasChanges && !PersonName.clean(firstName).isEmpty && !phone.isIncomplete }

    func limitNames() {
        if firstName.count > PersonName.maxLength { firstName = String(firstName.prefix(PersonName.maxLength)) }
        if lastName.count > PersonName.maxLength { lastName = String(lastName.prefix(PersonName.maxLength)) }
    }

    func limitBio() {
        if bio.count > Palette.maxBioLength { bio = String(bio.prefix(Palette.maxBioLength)) }
    }

    /// true — сохранено.
    func save(app: AppModel) async -> Bool {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let trimmed = bio.trimmingCharacters(in: .whitespacesAndNewlines)
            try await app.api.updateProfile(
                firstName: PersonName.clean(firstName),
                lastName: PersonName.clean(lastName),
                phone: .some(phone.phone),
                bio: trimmed,
                style: style
            )
            await app.reloadProfile()
            load(from: app.me)
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
}

/// Аватар с кнопкой-карандашом: нажатие открывает редактор аватарки.
struct EditableAvatar: View {
    var name: String
    var style: AvatarStyle
    var size: CGFloat = 112
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            AvatarView(name: name, style: style, size: size)
                .overlay(alignment: .bottomTrailing) {
                    Image(systemName: "pencil")
                        .font(.system(size: size * 0.14, weight: .bold))
                        .frame(width: size * 0.3, height: size * 0.3)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .offset(x: size * 0.02, y: size * 0.02)
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Изменить аватар")
    }
}

/// Поле «о себе» со счётчиком символов.
struct BioField: View {
    @Bindable var draft: ProfileDraft

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            TextField("Пара слов о себе", text: $draft.bio, axis: .vertical)
                .lineLimit(3...6)
                .padding(14)
                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))
                .onChange(of: draft.bio) { _, _ in draft.limitBio() }
            Text("\(draft.bio.count)/\(Palette.maxBioLength)")
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .padding(.trailing, 6)
        }
    }
}

// MARK: - Редактирование в настройках

struct EditProfileView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ProfileDraft()
    @State private var editingAvatar = false
    @FocusState private var focus: Field?

    enum Field: Hashable { case firstName, lastName, phone }

    private var phoneHint: String {
        if draft.phone.isIncomplete { return L("Осталось цифр: %@", "\(draft.phone.missingDigits)") }
        return L("Номер видят только те, кого вы добавили в контакты. Чтобы убрать номер, сотрите цифры.")
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 12) {
                    EditableAvatar(name: app.me?.displayName ?? app.myUsername, style: draft.style) { editingAvatar = true }
                    Button("Изменить аватар") { editingAvatar = true }
                        .font(.subheadline.weight(.semibold))
                }
                .padding(.top, 8)

                VStack(alignment: .leading, spacing: 8) {
                    sectionTitle(L("Имя"))
                    VStack(spacing: 0) {
                        TextField("Имя", text: $draft.firstName)
                            .textContentType(.givenName)
                            .focused($focus, equals: .firstName)
                            .submitLabel(.next)
                            .onSubmit { focus = .lastName }
                            .padding(14)
                        Divider().padding(.leading, 14)
                        TextField("Фамилия (по желанию)", text: $draft.lastName)
                            .textContentType(.familyName)
                            .focused($focus, equals: .lastName)
                            .submitLabel(.next)
                            .onSubmit { focus = .phone }
                            .padding(14)
                    }
                    .textInputAutocapitalization(.words)
                    .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))
                    .onChange(of: draft.firstName) { _, _ in draft.limitNames() }
                    .onChange(of: draft.lastName) { _, _ in draft.limitNames() }
                }

                VStack(alignment: .leading, spacing: 8) {
                    sectionTitle(L("Телефон"))
                    PhoneInput(country: $draft.phone.country, local: $draft.phone.local, focus: $focus, field: .phone)
                        .padding(14)
                        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))
                    Text(phoneHint)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6)
                }

                VStack(alignment: .leading, spacing: 8) {
                    sectionTitle(L("Логин"))
                    HStack {
                        Text("@\(app.myUsername)")
                        Spacer()
                        Image(systemName: "lock.fill")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                    }
                    .padding(14)
                    .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))
                    .accessibilityElement(children: .combine)
                    .accessibilityHint("Логин изменить нельзя")
                }

                VStack(alignment: .leading, spacing: 8) {
                    sectionTitle(L("О себе"))
                    BioField(draft: draft)
                }

                if let error = draft.error {
                    Label(error, systemImage: "exclamationmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(20)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Профиль")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if draft.busy {
                    ProgressView()
                } else {
                    Button("Сохранить", systemImage: "checkmark") {
                        Task { if await draft.save(app: app) { dismiss() } }
                    }
                    .disabled(!draft.canSave)
                }
            }
        }
        .onAppear { draft.load(from: app.me) }
        .sheet(isPresented: $editingAvatar) {
            AvatarEditorView(name: app.me?.displayName ?? app.myUsername, initial: draft.style) { style in
                draft.style = style
            }
        }
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.leading, 6)
    }
}

// MARK: - Шаг регистрации

/// После выбора имени: аватар и «о себе». Можно пропустить.
struct ProfileSetupView: View {
    @Environment(AppModel.self) private var app
    @State private var draft = ProfileDraft()
    @State private var editingAvatar = false
    @State private var errorCount = 0

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 10) {
                    Text("Настройте профиль")
                        .font(.largeTitle.weight(.bold))
                    Text("Фото, смайлик или фон и пара слов о себе. Всё можно поменять потом в настройках.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .padding(.top, 56)
                .staggeredAppear(0)

                VStack(spacing: 10) {
                    // Аватар «подпрыгивает», когда его поменяли в редакторе.
                    EditableAvatar(name: app.me?.displayName ?? app.myUsername, style: draft.style, size: 120) { editingAvatar = true }
                        .popOnChange(of: draft.style)
                    VStack(spacing: 2) {
                        Text(app.me?.displayName ?? app.myUsername)
                            .font(.headline)
                        Text("@\(app.myUsername)")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .staggeredAppear(1)

                BioField(draft: draft)
                    .staggeredAppear(2)

                if let error = draft.error {
                    Label(error, systemImage: "exclamationmark.circle.fill")
                        .font(.footnote.weight(.medium))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .transition(.move(edge: .top).combined(with: .opacity))
                        .shake(errorCount)
                }

                Button {
                    Task { await finish() }
                } label: {
                    PrimaryButtonLabel(title: L("Начать общение"), busy: draft.busy)
                }
                .buttonStyle(.glassProminent)
                .tint(.primary)
                .controlSize(.extraLarge)
                .disabled(draft.busy)
                .staggeredAppear(3)

                Button("Пропустить") { complete() }
                    .buttonStyle(.glass)
                    .staggeredAppear(4)
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
            .animation(.snappy, value: draft.error)
        }
        .scrollDismissesKeyboard(.interactively)
        .tint(.primary)
        .sensoryFeedback(.error, trigger: errorCount)
        .onAppear { draft.load(from: app.me) }
        .sheet(isPresented: $editingAvatar) {
            AvatarEditorView(name: app.me?.displayName ?? app.myUsername, initial: draft.style) { style in
                draft.style = style
            }
        }
    }

    private func finish() async {
        let saved = draft.hasChanges ? await draft.save(app: app) : true
        if saved {
            complete()
        } else {
            errorCount += 1
        }
    }

    /// Экран сразу уходит, поэтому вибрацию запускаем напрямую —
    /// модификатор на исчезающем экране мог бы не сработать.
    private func complete() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        app.finishProfileSetup()
    }
}
