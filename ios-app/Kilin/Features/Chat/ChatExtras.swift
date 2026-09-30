import SwiftUI

// MARK: - Закреплённые сообщения

/// Плашка под шапкой чата: закреплённое сообщение. Нажатие — к сообщению,
/// следующее нажатие — к следующему закреплённому (как в Telegram).
struct PinnedBar: View {
    var pinned: [PinnedMessage]
    @Binding var index: Int
    var onOpen: (PinnedMessage) -> Void
    var onUnpin: (PinnedMessage) -> Void

    private var position: Int { pinned.isEmpty ? 0 : index % pinned.count }

    var body: some View {
        if let pin = pinned.isEmpty ? nil : pinned[position] {
            HStack(spacing: 10) {
                Button {
                    onOpen(pin)
                    index = (position + 1) % pinned.count
                } label: {
                    HStack(spacing: 10) {
                        indicator
                        // Следующее закреплённое сменяет предыдущее: старый текст уезжает
                        // вверх, новый подъезжает снизу, а не подменяется рывком.
                        ZStack(alignment: .leading) {
                            texts(for: pin)
                                .id(pin.id)
                                .transition(swapTransition)
                        }
                        .clipped()
                        .animation(reduceMotion ? nil : .smooth(duration: 0.32), value: pin.id)
                        Spacer(minLength: 0)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("Закреплённое: %@", "\(pin.text)"))
                .accessibilityHint("Перейти к сообщению")

                Button("Открепить", systemImage: "xmark") { onUnpin(pin) }
                    .labelStyle(.iconOnly)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
                    .contentShape(Circle())
                    .buttonStyle(.plain)
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .padding(.vertical, 6)
            .glassEffect(.regular, in: .rect(cornerRadius: 18))
            .padding(.horizontal, 12)
            .padding(.top, 4)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var swapTransition: AnyTransition {
        .asymmetric(
            insertion: .move(edge: .bottom).combined(with: .opacity),
            removal: .move(edge: .top).combined(with: .opacity)
        )
    }

    private func texts(for pin: PinnedMessage) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(pinned.count > 1 ? L("Закреплённое %@ из %@", "\(position + 1)", "\(pinned.count)") : L("Закреплённое сообщение"))
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tint)
            HStack(spacing: 4) {
                if let kind = pin.attachment { Image(systemName: kind.symbol) }
                Text(pin.text).lineLimit(1)
            }
            .font(.subheadline)
            .foregroundStyle(.primary)
        }
    }

    /// Столбик слева: сколько закреплённых и какое из них сейчас.
    private var indicator: some View {
        VStack(spacing: 2) {
            ForEach(0..<min(pinned.count, 4), id: \.self) { i in
                Capsule()
                    .fill(TintShapeStyle.tint.opacity(i == min(position, 3) ? 1 : 0.3))
            }
        }
        .frame(width: 3, height: 32)
        .animation(.smooth(duration: 0.25), value: position)
        .accessibilityHidden(true)
    }
}

// MARK: - Поиск по чату

/// Поиск по всей истории чата на сервере (находит и расшифровки голосовых).
struct ChatSearchSheet: View {
    var store: ChatStore
    var onSelect: (SearchHit) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var hits: [SearchHit] = []
    @State private var searching = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            List {
                ForEach(hits) { hit in
                    Button {
                        dismiss()
                        onSelect(hit)
                    } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(hit.isOwn ? L("Вы") : (hit.sender == KilinAssistant.username ? KilinAssistant.displayName : hit.sender))
                                    .font(.caption.weight(.semibold))
                                Spacer()
                                Text(Formatters.listStamp(hit.date))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                            HStack(spacing: 4) {
                                if let kind = hit.attachment { Image(systemName: kind.symbol).foregroundStyle(.secondary) }
                                Text(hit.text).lineLimit(3)
                            }
                            .font(.subheadline)
                        }
                    }
                    .foregroundStyle(.primary)
                }
            }
            .overlay {
                if searching && hits.isEmpty {
                    ProgressView()
                } else if let failure {
                    ContentUnavailableView("Не получилось", systemImage: "wifi.exclamationmark", description: Text(failure))
                } else if query.trimmingCharacters(in: .whitespaces).count >= 2 && hits.isEmpty && !searching {
                    ContentUnavailableView.search(text: query)
                } else if hits.isEmpty {
                    ContentUnavailableView(
                        L("Поиск по чату"),
                        systemImage: "magnifyingglass",
                        description: Text("Ищем по всей переписке, включая текст голосовых.")
                    )
                }
            }
            .navigationTitle("Поиск в чате")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Слово или фраза"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть", role: .cancel) { dismiss() }
                }
            }
            .task(id: query) { await search() }
        }
    }

    private func search() async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else {
            hits = []
            failure = nil
            return
        }
        // Пауза: не спрашиваем сервер на каждую букву.
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled else { return }
        searching = true
        defer { searching = false }
        do {
            let result = try await store.search(q)
            guard !Task.isCancelled else { return }
            hits = result
            failure = nil
        } catch is CancellationError {
        } catch {
            failure = error.localizedDescription
        }
    }
}

// MARK: - Отложенная отправка

/// Когда отправить: быстрые варианты и своё время.
struct SchedulePickerSheet: View {
    var onPick: (Date) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var custom = Date().addingTimeInterval(3600)

    private var presets: [(String, Date)] {
        let now = Date()
        let calendar = Calendar.current
        var list: [(String, Date)] = [(L("Через час"), now.addingTimeInterval(3600))]
        if let evening = calendar.date(bySettingHour: 19, minute: 0, second: 0, of: now),
           evening.timeIntervalSince(now) > 1800 {
            list.append((L("Сегодня вечером"), evening))
        }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now),
           let morning = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) {
            list.append((L("Завтра утром"), morning))
        }
        let monday = DateComponents(hour: 9, minute: 0, weekday: 2)
        if let next = calendar.nextDate(after: now.addingTimeInterval(86_400), matching: monday, matchingPolicy: .nextTime) {
            list.append((L("В понедельник утром"), next))
        }
        return list
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(presets, id: \.0) { preset in
                        Button {
                            pick(preset.1)
                        } label: {
                            LabeledContent(preset.0) {
                                Text(Formatters.scheduleStamp(preset.1)).foregroundStyle(.secondary)
                            }
                        }
                        .foregroundStyle(.primary)
                    }
                } footer: {
                    Text("Сообщение уйдёт само в выбранное время, даже если вы не в сети.")
                }
                Section("Своё время") {
                    DatePicker(
                        L("Отправить"),
                        selection: $custom,
                        in: Date().addingTimeInterval(60)...,
                        displayedComponents: [.date, .hourAndMinute]
                    )
                    Button(L("Запланировать на %@", "\(Formatters.scheduleStamp(custom))")) { pick(custom) }
                }
            }
            .navigationTitle("Отправить позже")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", role: .cancel) { dismiss() }
                }
            }
        }
    }

    private func pick(_ date: Date) {
        dismiss()
        onPick(date)
    }
}

/// Свои отложенные сообщения чата: отправить сейчас или отменить.
struct ScheduledListSheet: View {
    var store: ChatStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(store.scheduled) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(Formatters.scheduleStamp(item.date))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tint)
                        HStack(spacing: 4) {
                            if let kind = item.attachment { Image(systemName: kind.symbol).foregroundStyle(.secondary) }
                            Text(item.text).lineLimit(4)
                        }
                    }
                    .swipeActions(edge: .trailing) {
                        Button("Отменить", systemImage: "trash", role: .destructive) {
                            Task { await store.cancelScheduled(item) }
                        }
                    }
                    .swipeActions(edge: .leading) {
                        Button("Отправить сейчас", systemImage: "paperplane") {
                            Task { await store.sendScheduledNow(item) }
                        }
                        .tint(.accentColor)
                    }
                    .contextMenu {
                        Button("Отправить сейчас", systemImage: "paperplane") {
                            Task { await store.sendScheduledNow(item) }
                        }
                        Button("Отменить", systemImage: "trash", role: .destructive) {
                            Task { await store.cancelScheduled(item) }
                        }
                    }
                }
            }
            .overlay {
                if store.scheduled.isEmpty {
                    ContentUnavailableView("Отложенных нет", systemImage: "clock", description: Text("Все сообщения уже отправлены."))
                }
            }
            .navigationTitle("Отложенные")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово") { dismiss() }
                }
            }
        }
    }
}
