import SwiftUI

/// Вкладка «Звонки»: история на этом устройстве, перезвонить в одно касание.
struct CallsView: View {
    @Environment(AppModel.self) private var app
    @State private var filter: Filter = .all

    enum Filter: String, CaseIterable, Identifiable {
        case all = "Все"
        case missed = "Пропущенные"
        var id: String { rawValue }

        var title: String {
            switch self {
            case .all: L("Все")
            case .missed: L("Пропущенные")
            }
        }
    }

    private var records: [CallRecord] {
        let all = app.calls.history.records
        return filter == .missed ? all.filter(\.missed) : all
    }

    var body: some View {
        NavigationStack {
            List {
                if records.isEmpty {
                    ContentUnavailableView(
                        filter == .missed ? L("Пропущенных нет") : L("Звонков пока не было"),
                        systemImage: "phone",
                        description: Text("Позвонить можно из профиля собеседника или долгим нажатием на чат.")
                    )
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
                ForEach(records) { record in
                    CallRecordRow(record: record) { callBack(record) }
                        .swipeActions {
                            Button("Удалить", systemImage: "trash", role: .destructive) {
                                app.calls.history.remove(record)
                            }
                        }
                }
            }
            .listStyle(.plain)
            .navigationTitle("Звонки")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Фильтр", selection: $filter) {
                        ForEach(Filter.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 240)
                }
                if !app.calls.history.records.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu("Ещё", systemImage: "ellipsis") {
                            Button("Очистить историю", systemImage: "trash", role: .destructive) {
                                app.calls.history.clear()
                            }
                        }
                    }
                }
            }
        }
    }

    private func callBack(_ record: CallRecord) {
        if let chat = app.chatList.chat(record.chatId) {
            app.call(chat)
        } else {
            app.calls.startCall(chatId: record.chatId, name: record.name, style: record.style)
        }
    }
}

private struct CallRecordRow: View {
    var record: CallRecord
    var onCall: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(name: record.name, style: record.style, size: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(record.name)
                    .font(.body.weight(.medium))
                    .foregroundStyle(record.missed ? Color.red : Color.primary)
                HStack(spacing: 4) {
                    Image(systemName: record.outgoing ? "phone.arrow.up.right" : (record.missed ? "phone.arrow.down.left.fill" : "phone.arrow.down.left"))
                    Text(detail)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer()
            Text(Formatters.listStamp(record.date))
                .font(.caption)
                .foregroundStyle(.secondary)
            Button(action: onCall) {
                Image(systemName: "phone.fill")
                    .frame(width: 36, height: 36)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            .glassEffect(.regular.interactive(), in: .circle)
            .accessibilityLabel(L("Позвонить %@", "\(record.name)"))
        }
        .accessibilityElement(children: .combine)
    }

    private var detail: String {
        if record.missed { return L("Пропущенный") }
        let kind = record.outgoing ? L("Исходящий") : L("Входящий")
        return record.duration > 0 ? "\(kind), \(Formatters.duration(record.duration))" : kind
    }
}

/// Плашка идущего звонка над таб-баром (tabViewBottomAccessory).
struct ActiveCallBar: View {
    @Environment(AppModel.self) private var app
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    var body: some View {
        let calls = app.calls
        HStack(spacing: 10) {
            Button {
                calls.isScreenPresented = true
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "phone.fill")
                        .foregroundStyle(.green)
                        .symbolEffect(.pulse, options: .repeating)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(calls.current?.name ?? L("Звонок")).font(.subheadline.weight(.semibold)).lineLimit(1)
                        if placement != .inline {
                            CallTimerText(startedAt: calls.current?.startedAt, fallback: calls.statusText)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Button {
                calls.toggleMute()
            } label: {
                Image(systemName: calls.muted ? "mic.slash.fill" : "mic.fill")
            }
            .accessibilityLabel(calls.muted ? L("Включить микрофон") : L("Выключить микрофон"))

            Button {
                calls.hangUp()
            } label: {
                Image(systemName: "phone.down.fill").foregroundStyle(.red)
            }
            .accessibilityLabel("Завершить звонок")
        }
        .padding(.horizontal, 14)
    }
}

/// Таймер разговора, обновляется раз в секунду.
struct CallTimerText: View {
    var startedAt: Date?
    var fallback: String

    var body: some View {
        if let startedAt {
            TimelineView(.periodic(from: startedAt, by: 1)) { context in
                Text(Formatters.duration(context.date.timeIntervalSince(startedAt)))
                    .monospacedDigit()
            }
        } else {
            Text(fallback)
        }
    }
}
