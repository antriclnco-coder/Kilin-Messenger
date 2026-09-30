import SwiftUI

/// «Профиль → Устройства»: где выполнен вход в аккаунт. Чужие сеансы можно
/// завершить по одному или все сразу — но, как в Telegram, не раньше чем
/// через сутки после входа на этом устройстве (иначе укравший пароль
/// выгнал бы владельца).
struct DevicesView: View {
    @Environment(AppModel.self) private var app
    @State private var sessions: [DeviceSession] = []
    @State private var canTerminate = true
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?
    @State private var confirmAll = false
    @State private var pending: DeviceSession?

    private var current: DeviceSession? { sessions.first { $0.current } }
    private var others: [DeviceSession] { sessions.filter { !$0.current } }

    var body: some View {
        List {
            if let current {
                Section {
                    SessionRow(session: current)
                    if !others.isEmpty {
                        Button("Завершить все другие сеансы", role: .destructive) { confirmAll = true }
                            .disabled(!canTerminate || busy)
                    }
                } header: {
                    Text("Это устройство")
                } footer: {
                    if !others.isEmpty && !canTerminate {
                        Text("Завершать другие сеансы можно через сутки после входа на этом устройстве.")
                    } else {
                        Text("Выйти на всех устройствах, кроме этого.")
                    }
                }
            }

            if !others.isEmpty {
                Section("Активные сеансы") {
                    ForEach(others) { session in
                        SessionRow(session: session)
                            .contentShape(.rect)
                            .onTapGesture { if canTerminate { pending = session } }
                            .swipeActions {
                                if canTerminate {
                                    Button("Завершить", role: .destructive) {
                                        Task { await terminate(session) }
                                    }
                                }
                            }
                    }
                }
            } else if loaded {
                Section {
                    Text("Других устройств нет — вход выполнен только здесь.")
                        .foregroundStyle(.secondary)
                }
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
        }
        .overlay {
            if !loaded && error == nil { ProgressView() }
        }
        .navigationTitle("Устройства")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .confirmationDialog(
            L("Завершить все другие сеансы?"),
            isPresented: $confirmAll,
            titleVisibility: .visible
        ) {
            Button("Завершить", role: .destructive) { Task { await terminateOthers() } }
        } message: {
            Text("На других устройствах придётся войти заново.")
        }
        .confirmationDialog(
            L("Завершить сеанс?"),
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible,
            presenting: pending
        ) { session in
            Button("Завершить сеанс", role: .destructive) { Task { await terminate(session) } }
        } message: { session in
            Text(L("%@ выйдет из аккаунта.", "\(session.title)"))
        }
    }

    private func load() async {
        do {
            let response = try await app.api.deviceSessions()
            sessions = response.sessions
            canTerminate = response.canTerminate
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }

    private func terminate(_ session: DeviceSession) async {
        busy = true
        defer { busy = false }
        do {
            try await app.api.terminateSession(session.id)
            withAnimation { sessions.removeAll { $0.id == session.id } }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func terminateOthers() async {
        busy = true
        defer { busy = false }
        do {
            try await app.api.terminateOtherSessions()
            withAnimation { sessions.removeAll { !$0.current } }
            app.notice = L("Другие сеансы завершены")
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct SessionRow: View {
    var session: DeviceSession

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.title2)
                .foregroundStyle(.tint)
                .frame(width: 32)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title)
                    .font(.body.weight(.medium))
                if !session.subtitle.isEmpty {
                    Text(session.subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Text(activity)
                    .font(.footnote)
                    .foregroundStyle(session.current ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var icon: String {
        let name = session.title.lowercased()
        if name.contains("ipad") { return "ipad" }
        if name.contains("iphone") { return "iphone" }
        return "desktopcomputer"
    }

    private var activity: String {
        if session.current { return L("в сети") }
        let last = Date(timeIntervalSince1970: session.lastActiveAt / 1000)
        var parts: [String] = []
        if let ip = session.ip { parts.append(ip) }
        parts.append(Date.now.timeIntervalSince(last) < 120
            ? L("в сети")
            : last.formatted(.relative(presentation: .named)))
        return parts.joined(separator: " · ")
    }
}
