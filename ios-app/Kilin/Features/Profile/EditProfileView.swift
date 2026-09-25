import SwiftUI

/// Черновик профиля: аватар и «о себе» правятся локально и уходят
/// на сервер одним запросом.
@MainActor
@Observable
final class ProfileDraft {
    var style: AvatarStyle = .empty
    var bio = ""
    var busy = false
    var error: String?

    private var original: (style: AvatarStyle, bio: String) = (.empty, "")

    func load(from profile: MyProfile?) {
        style = profile?.style ?? .empty
        bio = profile?.bio ?? ""
        original = (style, bio)
    }

    var hasChanges: Bool { style != original.style || bio != original.bio }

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
            try await app.api.updateProfile(bio: trimmed, style: style)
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

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 12) {
                    EditableAvatar(name: app.myUsername, style: draft.style) { editingAvatar = true }
                    Button("Изменить аватар") { editingAvatar = true }
                        .font(.subheadline.weight(.semibold))
                }
                .padding(.top, 8)

                VStack(alignment: .leading, spacing: 8) {
                    Text("Имя")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.leading, 6)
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
                    .accessibilityHint("Имя изменить нельзя")
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text("О себе")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.leading, 6)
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
                    .disabled(!draft.hasChanges)
                }
            }
        }
        .onAppear { draft.load(from: app.me) }
        .sheet(isPresented: $editingAvatar) {
            AvatarEditorView(name: app.myUsername, initial: draft.style) { style in
                draft.style = style
            }
        }
    }
}

// MARK: - Шаг регистрации

/// После выбора имени: аватар и «о себе». Можно пропустить.
struct ProfileSetupView: View {
    @Environment(AppModel.self) private var app
    @State private var draft = ProfileDraft()
    @State private var editingAvatar = false

    var body: some View {
        ZStack {
            KilinBackdrop()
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
                    .padding(.top, 40)

                    VStack(spacing: 10) {
                        EditableAvatar(name: app.myUsername, style: draft.style, size: 120) { editingAvatar = true }
                        Text("@\(app.myUsername)")
                            .font(.headline)
                    }

                    BioField(draft: draft)

                    if let error = draft.error {
                        Text(error).font(.footnote.weight(.medium))
                    }

                    Button {
                        Task {
                            let saved = draft.hasChanges ? await draft.save(app: app) : true
                            if saved { app.finishProfileSetup() }
                        }
                    } label: {
                        Group {
                            if draft.busy { ProgressView() } else { Text("Начать общение").fontWeight(.semibold) }
                        }
                        .foregroundStyle(Color(.systemBackground))
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(.primary)
                    .controlSize(.extraLarge)
                    .disabled(draft.busy)

                    Button("Пропустить") { app.finishProfileSetup() }
                        .buttonStyle(.glass)
                }
                .padding(24)
                .frame(maxWidth: 480)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .tint(.primary)
        .onAppear { draft.load(from: app.me) }
        .sheet(isPresented: $editingAvatar) {
            AvatarEditorView(name: app.myUsername, initial: draft.style) { style in
                draft.style = style
            }
        }
    }
}
