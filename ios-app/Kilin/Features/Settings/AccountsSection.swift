import SwiftUI

/// «Профиль → Аккаунты»: активный аккаунт с галочкой, второй — касанием
/// переключиться, «Добавить аккаунт», пока их меньше `SavedAccount.limit`.
struct AccountsSection: View {
    @Environment(AppModel.self) private var app
    /// Аккаунт, на который переключаемся, когда в очереди есть неотправленное.
    @State private var pendingSwitch: SavedAccount?
    @State private var confirmAdd = false

    var body: some View {
        Section {
            ForEach(app.accounts) { account in
                row(account)
            }
            if app.canAddAccount {
                Button {
                    if Outbox.shared.items.isEmpty {
                        Task { await app.startAddingAccount() }
                    } else {
                        confirmAdd = true
                    }
                } label: {
                    Label {
                        Text("Добавить аккаунт")
                    } icon: {
                        Image(systemName: "plus")
                            .font(.system(size: 17, weight: .semibold))
                            .frame(width: 22, height: 22)
                    }
                }
                .foregroundStyle(.tint)
            }
        } header: {
            Text("Аккаунты")
        } footer: {
            if app.accounts.count >= SavedAccount.limit {
                Text(L("На устройстве можно держать не больше %@ аккаунтов. Уведомления приходят только активному.", "\(SavedAccount.limit)"))
            } else {
                Text("Войдите во второй аккаунт и переключайтесь между ними без повторного входа.")
            }
        }
        .confirmationDialog(
            L("Неотправленные сообщения будут удалены"),
            isPresented: Binding(get: { pendingSwitch != nil }, set: { if !$0 { pendingSwitch = nil } }),
            titleVisibility: .visible,
            presenting: pendingSwitch
        ) { account in
            Button("Переключиться", role: .destructive) {
                Task { await app.switchAccount(to: account) }
            }
        }
        .confirmationDialog(
            L("Неотправленные сообщения будут удалены"),
            isPresented: $confirmAdd,
            titleVisibility: .visible
        ) {
            Button("Добавить аккаунт", role: .destructive) {
                Task { await app.startAddingAccount() }
            }
        }
    }

    private func row(_ account: SavedAccount) -> some View {
        let active = account.token == app.activeAccountToken
        return Button {
            guard !active else { return }
            if Outbox.shared.items.isEmpty {
                Task { await app.switchAccount(to: account) }
            } else {
                pendingSwitch = account
            }
        } label: {
            HStack(spacing: 12) {
                AvatarView(name: account.displayName, style: account.style, size: 36)
                VStack(alignment: .leading, spacing: 1) {
                    Text(account.displayName)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if !account.username.isEmpty {
                        Text("@\(account.username)")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if active {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.tint)
                } else if app.switchingAccount {
                    ProgressView()
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(app.switchingAccount)
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityHint(active ? L("Активный аккаунт") : L("Переключиться на этот аккаунт"))
    }
}
