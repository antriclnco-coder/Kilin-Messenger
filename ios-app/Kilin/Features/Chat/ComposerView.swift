import SwiftUI
import AVFoundation
import Photos
import PhotosUI
import UniformTypeIdentifiers

/// Панель ввода — навигационный слой, поэтому на стекле.
/// Скрепка, поле и кнопка «микрофон ↔ отправить» — в одном
/// GlassEffectContainer, кнопка морфится через glassEffectID.
struct ComposerView: View {
    @Bindable var store: ChatStore
    var isGroup: Bool

    @Environment(ThemeStore.self) private var themes
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var accent: Color { themes.current.accentColor }

    @State private var recorder = VoiceRecorder()
    private var videoNote: VideoNoteRecorder { store.videoNote }
    /// Подсказку «удерживайте…» показываем только в первый раз.
    @AppStorage("kilin.recordHintShown") private var recordHintShown = false
    /// Кнопка записи — кружок, а не голосовое (переключается нажатием, как в Telegram).
    @AppStorage("kilin.recordVideoNote") private var videoMode = false
    /// Палец на кнопке записи: когда нажали (nil — отпустили).
    @State private var pressStart: Date?
    /// Сбрасывается и при прерванном жесте, когда `onEnded` не приходит.
    @GestureState private var recordPressed = false
    /// Нажатие началось во время записи без рук — это «Отправить».
    @State private var pressWasRecording = false
    /// Это нажатие уже начало запись (удержанием).
    @State private var pressStartedRecording = false
    @State private var holdTask: Task<Void, Never>?
    /// Запись идёт, пока держат кнопку; отпустили — отправить.
    @State private var holding = false
    /// Камера или микрофон ещё включаются.
    @State private var startingRecording = false
    @State private var lockTick = 0
    @State private var recordHint: String?
    @State private var smartReplies = SmartReplyModel()
    @State private var showAttachments = false
    /// Выбор из листа вложений — выполняется, когда лист закроется.
    @State private var attachmentAction: AttachmentAction?
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showPhotoPicker = false
    @State private var showFiles = false
    @State private var processing = false
    @State private var sentCount = 0
    /// Стрелка «выстреливает» (`sendArrowLaunch`), а кнопка «Отправить» ещё
    /// ~0,26 с не превращается в микрофон — пузырь вылетает именно из неё.
    @State private var launchTick = 0
    @State private var launching = false
    @State private var mediaError: String?
    @State private var showSchedule = false
    @State private var showScheduled = false
    /// Клавиатура была открыта до листа «+» — вернуть её, если лист закрыли без выбора.
    @State private var refocusAfterSheet = false
    /// Фокус поля ввода (`ComposerTextView` сам сообщает, когда его тронули).
    @State private var focused = false
    @Namespace private var glass

    private var hasText: Bool {
        !store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var isRecording: Bool { recorder.isRecording || videoNote.isRecording }
    /// Kilin видео не видит — в чате с ним кнопка записи всегда голосовая.
    private var usesVideo: Bool { videoMode && !store.isAssistant }

    var body: some View {
        VStack(spacing: 8) {
            if let reply = store.replyTo {
                GlassBanner {
                    contextLine(
                        icon: "arrowshape.turn.up.left",
                        title: L("Ответ %@", "\(reply.sender == KilinAssistant.username ? KilinAssistant.displayName : reply.sender)"),
                        text: reply.previewText
                    ) { store.replyTo = nil }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let editing = store.editing {
                GlassBanner {
                    contextLine(icon: "pencil", title: L("Редактирование"), text: editing.previewText) {
                        store.cancelEditing()
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if !store.scheduled.isEmpty, store.editing == nil {
                Button {
                    showScheduled = true
                } label: {
                    GlassBanner {
                        HStack(spacing: 10) {
                            Image(systemName: "clock").foregroundStyle(accent)
                            Text(scheduledSummary)
                                .font(.caption)
                                .lineLimit(1)
                            Spacer()
                            Image(systemName: "chevron.up")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityHint("Открыть отложенные сообщения")
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let notice = store.notice {
                GlassBanner {
                    contextLine(icon: "clock.badge.checkmark", title: L("Отложено"), text: notice) {
                        store.notice = nil
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: notice) {
                    try? await Task.sleep(for: .seconds(3))
                    withAnimation { if store.notice == notice { store.notice = nil } }
                }
            }
            if let recordHint {
                GlassBanner {
                    contextLine(icon: usesVideo ? "video" : "mic", title: usesVideo ? L("Видеосообщение") : L("Голосовое"), text: recordHint) {
                        self.recordHint = nil
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: recordHint) {
                    try? await Task.sleep(for: .seconds(2.5))
                    withAnimation { if self.recordHint == recordHint { self.recordHint = nil } }
                }
            }
            if let mediaError {
                GlassBanner {
                    contextLine(icon: "exclamationmark.triangle", title: L("Не удалось отправить"), text: mediaError) {
                        self.mediaError = nil
                    }
                }
            }

            if !smartReplies.suggestions.isEmpty, !hasText, store.editing == nil, !isRecording {
                smartReplyRow
                    .transition(.opacity)
            }

            // Набирают «@» в группе — список участников, как в Telegram.
            if isGroup, store.editing == nil, !isRecording, let mentions = store.mentionSuggestions(), !mentions.isEmpty {
                MentionSuggestions(members: mentions) { username in
                    store.insertMention(username)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            // В чате с ботом набирают «/» — команды бота с описанием.
            if store.editing == nil, !isRecording, let commands = store.commandSuggestions(), !commands.isEmpty {
                CommandSuggestions(commands: commands) { command in
                    store.pickCommand(command)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            GlassEffectContainer(spacing: 10) {
                HStack(alignment: .bottom, spacing: 10) {
                    if isRecording {
                        recordingControls
                    } else {
                        inputControls
                    }
                    // Кнопка справа — отдельно: кнопка записи остаётся той же
                    // во время записи, и жест удержания не обрывается.
                    actionButton
                }
            }
            // Точка вылета своего сообщения — центр кнопки справа (44×44):
            // «Отправить» и при наборе, и при записи голосового.
            .onGeometryChange(for: CGPoint.self) { proxy in
                let frame = proxy.frame(in: .global)
                return CGPoint(x: frame.maxX - 22, y: frame.maxY - 22)
            } action: { center in
                store.sendOrigin = center
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        // Панель ввода задаёт нижний отступ ленты: пружинящая анимация её
        // высоты раскачивала всю ленту. Поэтому — плавно и без отскока.
        .animation(Self.motion, value: store.replyTo?.id)
        .animation(Self.motion, value: store.editing?.id)
        .animation(Self.motion, value: hasText)
        .animation(Self.motion, value: isRecording)
        .animation(Self.motion, value: holding)
        .animation(Self.motion, value: recordHint)
        .animation(Self.motion, value: store.scheduled)
        .animation(Self.motion, value: store.notice)
        .animation(Self.motion, value: smartReplies.suggestions)
        .animation(Self.motion, value: mediaError)
        .animation(Self.motion, value: launching)
        // Подсказки «/» и «@» выезжают и сворачиваются плавно, а не появляются рывком.
        .animation(Self.motion, value: store.commandSuggestions()?.count)
        .animation(Self.motion, value: isGroup ? store.mentionSuggestions()?.count : nil)
        .sheet(isPresented: $showSchedule) {
            SchedulePickerSheet { date in
                Task { await store.schedule(at: date) }
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $showScheduled) {
            ScheduledListSheet(store: store)
                .presentationDetents([.medium, .large])
        }
        .onChange(of: store.draft) { _, _ in
            if hasText { store.userTyped() }
        }
        // Собеседники видят «записывает голосовое…» или «записывает видео…».
        .onChange(of: isRecording) { _, recording in
            store.recordingChanged(recording ? (videoNote.isRecording ? .video : .voice) : nil)
        }
        .task(id: isGroup) {
            if isGroup { await store.loadMembersIfNeeded() }
        }
        .onChange(of: store.editing?.id) { _, id in
            if id != nil, !showAttachments { focused = true }
        }
        .onChange(of: store.replyTo?.id) { _, id in
            if id != nil, !showAttachments, !isRecording { focused = true }
        }
        .sheet(isPresented: $showAttachments, onDismiss: runAttachmentAction) {
            AttachmentSheet(caption: $store.draft) { attachmentAction = $0 }
                .presentationDetents([.medium, .large])
        }
        // Системная медиатека — когда доступа к фото нет: ей он не нужен.
        .photosPicker(
            isPresented: $showPhotoPicker,
            selection: $photoItems,
            maxSelectionCount: AttachmentSheet.maxSelection,
            selectionBehavior: .ordered,
            matching: .any(of: [.images, .videos]),
            preferredItemEncoding: .compatible
        )
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            photoItems = []
            Task { await sendEach(items, encode: Self.encodePicked) }
        }
        .fileImporter(
            isPresented: $showFiles,
            allowedContentTypes: [.image, .movie],
            allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls):
                let picked = Array(urls.prefix(AttachmentSheet.maxSelection))
                Task { await sendEach(picked, encode: Self.encodeFile) }
            case .failure(let error):
                mediaError = error.localizedDescription
            }
        }
        // Мягкий короткий толчок в момент вылета: «успех» с двойным
        // стуком был слишком тяжёлым для каждого сообщения.
        .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.8), trigger: sentCount)
        .sensoryFeedback(.impact(weight: .medium), trigger: holding) { _, new in new }
        .sensoryFeedback(.impact(weight: .light), trigger: lockTick)
        .sensoryFeedback(.selection, trigger: videoMode)
        .onAppear {
            videoNote.onAutoStop = { finishRecording() }
        }
        .onDisappear {
            // Ушли из чата посреди записи — ничего не отправляем.
            holdTask?.cancel()
            holding = false
            videoNote.cancel()
            if recorder.isRecording { recorder.cancel() }
        }
        .task(id: store.timeline.last?.id) {
            // Kilin и так ответит сам — подсказывать ответы ему незачем; в канале отвечать некому.
            guard !store.isAssistant, !store.isChannel else { return }
            await smartReplies.update(for: store.timeline, isGroup: isGroup)
        }
        .animation(Self.motion, value: store.assistant?.isBusy)
    }

    private static let motion = Animation.smooth(duration: 0.25)

    /// Подсказки упоминаний: до шести участников, нажатие вставляет «@логин ».
    private struct MentionSuggestions: View {
        var members: [ChatMember]
        var onPick: (String) -> Void

        var body: some View {
            VStack(spacing: 0) {
                ForEach(members) { member in
                    if let username = member.username {
                        Button { onPick(username) } label: {
                            HStack(spacing: 10) {
                                AvatarView(name: member.displayName, style: member.style, size: 30)
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(member.displayName)
                                        .font(.subheadline.weight(.semibold))
                                        .lineLimit(1)
                                    Text("@\(username)")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 7)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L("Упомянуть %@", "\(member.displayName)"))
                    }
                }
            }
            .padding(.vertical, 4)
            .glassEffect(.regular, in: .rect(cornerRadius: 22))
        }
    }

    // MARK: Поле ввода

    @ViewBuilder
    private var inputControls: some View {
        Button {
            refocusAfterSheet = focused
            focused = false
            showAttachments = true
        } label: {
            Group {
                if processing {
                    ProgressView()
                } else {
                    Image(systemName: "plus")
                        .font(.system(size: 18, weight: .semibold))
                }
            }
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .glassEffect(.regular.interactive(), in: .circle)
        .glassEffectID("attach", in: glass)
        .disabled(processing || store.editing != nil)
        .accessibilityLabel("Прикрепить")

        // UITextView, а не TextField: «Формат» в меню выделения (ComposerTextView).
        ComposerTextView(text: $store.draft, isFocused: $focused, placeholder: placeholder, tint: accent)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .topLeading) {
                if store.draft.isEmpty {
                    Text(placeholder)
                        .foregroundStyle(Color(uiColor: .placeholderText))
                        .lineLimit(1)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .frame(minHeight: 44)
            // Касание в любом месте капсулы (и в отступах вокруг текста) — курсор в поле.
            .contentShape(.rect(cornerRadius: 22))
            .onTapGesture { if !focused { focused = true } }
            .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
            .glassEffectID("field", in: glass)
    }

    private var placeholder: String {
        store.editing != nil ? L("Новый текст") : (store.isAssistant ? L("Спросите Kilin") : L("Сообщение"))
    }

    // MARK: Кнопка справа

    @ViewBuilder
    private var actionButton: some View {
        if !isRecording, hasText || store.editing != nil || launching {
            Button(action: send) {
                Image(systemName: store.editing == nil ? "arrow.up" : "checkmark")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(.white)
                    .sendArrowLaunch(trigger: launchTick, isEnabled: !reduceMotion)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.tint(accent).interactive(), in: .circle)
            .glassEffectID("action", in: glass)
            // Долгое нажатие на «Отправить» — отправить позже.
            .contextMenu {
                if store.editing == nil {
                    Button("Отправить позже", systemImage: "clock") { showSchedule = true }
                }
            }
            // При редактировании кнопка видна и с пустым полем — но пустым
            // сообщение не сохранить, пусть это будет видно.
            // Во время вылета поле уже пустое, но кнопка не тускнеет.
            .disabled(!hasText && !launching)
            .opacity(hasText || launching ? 1 : 0.5)
            .accessibilityLabel(store.editing == nil ? L("Отправить") : L("Сохранить"))
            .keyboardShortcut(.return, modifiers: .command)
        } else if !isRecording, store.assistant?.isBusy == true {
            // Kilin отвечает — вместо микрофона «Остановить», как в чат-ботах.
            Button {
                Task { await store.stopAssistant() }
            } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.tint(accent).interactive(), in: .circle)
            .glassEffectID("action", in: glass)
            .accessibilityLabel("Остановить ответ Kilin")
            .keyboardShortcut(".", modifiers: .command)
        } else {
            recordButton
        }
    }

    // MARK: Запись голосового и кружка

    /// Слева корзина, посередине время записи; кнопка справа — `recordButton`.
    @ViewBuilder
    private var recordingControls: some View {
        Button {
            cancelRecording()
        } label: {
            Image(systemName: "trash")
                .font(.system(size: 17, weight: .semibold))
                .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.red)
        .glassEffect(.regular.interactive(), in: .circle)
        .glassEffectID("attach", in: glass)
        .accessibilityLabel("Отменить запись")

        HStack(spacing: 10) {
            Circle().fill(.red).frame(width: 9, height: 9)
                .symbolEffect(.pulse, options: .repeating, isActive: true)
            Text(Formatters.duration(recordingDuration))
                .font(.body.monospacedDigit())
            if holding {
                // Как в Telegram: палец влево — отмена, вверх — запись без рук.
                Text("‹ влево — отмена")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity)
            } else if videoNote.isRecording {
                Text("Видеосообщение")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                WaveformBars(levels: recorder.levels, progress: 1, tint: accent)
                    .frame(height: 24)
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, minHeight: 44)
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
        .glassEffectID("field", in: glass)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("Идёт запись, %@", "\(Formatters.duration(recordingDuration))"))
    }

    private var recordingDuration: TimeInterval {
        videoNote.isRecording ? videoNote.duration : recorder.duration
    }

    /// Микрофон или камера, как в Telegram: нажатие переключает, удержание
    /// записывает, отпустили — отправлено; вверх — запись без рук, влево — отмена.
    /// Во время записи без рук это кнопка «Отправить».
    private var recordButton: some View {
        Image(systemName: isRecording ? "arrow.up" : (usesVideo ? "video" : "mic"))
            .font(.system(size: 18, weight: isRecording ? .bold : .semibold))
            .foregroundStyle(isRecording ? Color.white : Color.primary)
            .contentTransition(.symbolEffect(.replace))
            .frame(width: 44, height: 44)
            .contentShape(Circle())
            .glassEffect(isRecording ? .regular.tint(accent).interactive() : .regular.interactive(), in: .circle)
            .glassEffectID("action", in: glass)
            .scaleEffect(holding ? 1.2 : 1)
            .overlay(alignment: .top) {
                if holding {
                    Image(systemName: "lock")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(width: 36, height: 44)
                        .glassEffect(.regular, in: .capsule)
                        .offset(y: -64)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                        .accessibilityHidden(true)
                }
            }
            .gesture(
                DragGesture(minimumDistance: 0)
                    .updating($recordPressed) { _, pressed, _ in pressed = true }
                    .onChanged(recordPressChanged)
                    .onEnded { _ in recordPressEnded() }
            )
            .onChange(of: recordPressed) { _, pressed in
                if !pressed, pressStart != nil { recordPressEnded() }
            }
            .accessibilityElement()
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(isRecording ? L("Отправить") : (usesVideo ? L("Записать видеосообщение") : L("Записать голосовое")))
            .accessibilityAction {
                if isRecording {
                    finishRecording()
                } else {
                    Task { await startRecording() }
                }
            }
            .accessibilityAction(named: usesVideo ? L("Переключить на голосовое") : L("Переключить на видеосообщение")) {
                toggleRecordMode()
            }
    }

    private var smartReplyRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    ForEach(smartReplies.suggestions, id: \.self) { suggestion in
                        Button(suggestion) {
                            store.draft = suggestion
                            focused = true
                        }
                        .buttonStyle(.glass)
                        .controlSize(.small)
                    }
                }
                .padding(.horizontal, 4)
            }
        }
        .accessibilityLabel("Быстрые ответы")
    }

    private func contextLine(icon: String, title: String, text: String, onClose: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).foregroundStyle(accent)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(accent)
                Text(text).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            Button(action: onClose) {
                Image(systemName: "xmark").font(.caption.weight(.bold))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Отменить")
        }
    }

    private var scheduledSummary: String {
        guard let first = store.scheduled.first else { return "" }
        if store.scheduled.count == 1 { return L("Отложенное — %@", "\(Formatters.scheduleStamp(first.date))") }
        return L("Отложенных: %@, ближайшее %@", "\(store.scheduled.count)", "\(Formatters.scheduleStamp(first.date))")
    }

    // MARK: Отправка

    private func send() {
        guard hasText else { return }
        let isNew = store.editing == nil
        store.sendText()
        sentCount += 1
        smartReplies.suggestions = []
        if isNew { launchSendButton() }
    }

    /// Стрелка вылетает, кнопка остаётся «Отправить», пока пузырь выходит из неё.
    private func launchSendButton() {
        launchTick += 1
        launching = true
        let tick = launchTick
        Task {
            try? await Task.sleep(for: .milliseconds(260))
            // Отправили ещё раз — кнопку отпустит уже новая отправка.
            if launchTick == tick { launching = false }
        }
    }

    // MARK: Запись: жест

    private func recordPressChanged(_ value: DragGesture.Value) {
        if pressStart == nil {
            pressStart = .now
            pressWasRecording = isRecording || startingRecording
            pressStartedRecording = false
            // Запись без рук уже идёт — нажатие отправит её (`recordPressEnded`).
            guard !pressWasRecording else { return }
            holdTask = Task {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                pressStartedRecording = true
                startingRecording = true
                let started = await startRecording()
                startingRecording = false
                // Отпустили, пока включалась камера или спрашивали доступ, —
                // запись продолжается без рук.
                if started, pressStart != nil { holding = true }
            }
            return
        }
        guard holding else { return }
        if value.translation.height < -70 {
            holding = false
            lockTick += 1
        } else if value.translation.width < -110 {
            cancelRecording()
        }
    }

    private func recordPressEnded() {
        let task = holdTask
        holdTask = nil
        pressStart = nil
        if holding {
            finishRecording()
        } else if startingRecording {
            // Камера ещё включается — запись пойдёт без рук.
            return
        } else if pressWasRecording {
            if isRecording { finishRecording() }
        } else if !pressStartedRecording {
            // Короткое нажатие — переключить голосовое ↔ кружок.
            task?.cancel()
            toggleRecordMode()
        }
        // Иначе в этом нажатии запись закрепили (вверх) или отменили (влево).
    }

    private func toggleRecordMode() {
        if !store.isAssistant { videoMode.toggle() }
        // Как пользоваться — объясняем один раз, дальше только смена значка.
        guard !recordHintShown else { return }
        recordHintShown = true
        if store.isAssistant {
            recordHint = L("Удерживайте, чтобы записать голосовое")
        } else {
            recordHint = videoMode
                ? L("Удерживайте, чтобы записать кружок. Нажмите — голосовое")
                : L("Удерживайте, чтобы записать голосовое. Нажмите — кружок")
        }
    }

    @discardableResult
    private func startRecording() async -> Bool {
        focused = false
        recordHint = nil
        VoicePlayer.shared.stop()
        RoundVideoPlayer.shared.stop()
        if usesVideo {
            if await videoNote.start() { return true }
            let denied = AVCaptureDevice.authorizationStatus(for: .video) != .authorized
                || AVCaptureDevice.authorizationStatus(for: .audio) != .authorized
            mediaError = denied
                ? L("Нет доступа к камере или микрофону — разрешите их в Настройках")
                : L("Не удалось включить камеру — попробуйте ещё раз")
            return false
        }
        if await recorder.start() { return true }
        mediaError = L("Нет доступа к микрофону — разрешите его в Настройках")
        return false
    }

    private func cancelRecording() {
        holding = false
        if videoNote.isRecording {
            videoNote.cancel()
        } else {
            recorder.cancel()
        }
    }

    private func finishRecording() {
        holding = false
        if videoNote.isRecording {
            Task {
                // Отпустили кнопку в тот же миг, когда запись кончилась сама, —
                // первая остановка уже идёт, вторая дала бы ложную ошибку.
                guard videoNote.isRecording else { return }
                let url: URL
                switch await videoNote.stop() {
                case .file(let recorded):
                    url = recorded
                case .tooShort:
                    mediaError = L("Кружок слишком короткий — удерживайте кнопку дольше")
                    return
                case .failed:
                    mediaError = L("Кружок не записался — попробуйте ещё раз")
                    return
                }
                processing = true
                defer { processing = false }
                do {
                    store.send(attachment: try await MediaEncoder.videoNote(at: url))
                    sentCount += 1
                } catch {
                    mediaError = error.localizedDescription
                }
            }
            return
        }
        guard let url = recorder.stop() else { return }
        do {
            store.send(attachment: try MediaEncoder.voice(at: url))
            sentCount += 1
        } catch {
            mediaError = error.localizedDescription
        }
    }

    /// Лист вложений закрылся — выполнить то, что в нём выбрали.
    private func runAttachmentAction() {
        let refocus = refocusAfterSheet
        refocusAfterSheet = false
        guard let action = attachmentAction else {
            // Лист закрыли без выбора — клавиатура возвращается, как была.
            if refocus { focused = true }
            return
        }
        attachmentAction = nil
        switch action {
        case .sendAssets(let assets):
            Task { await sendEach(assets, encode: Self.encodeAsset) }
        case .sendCaptured(let result):
            Task { await sendEach([result], encode: Self.encodeCaptured) }
        case .openFiles:
            showFiles = true
        case .openPhotoPicker:
            showPhotoPicker = true
        }
    }

    /// Вложения уходят по одному, по порядку выбора. Подпись — к первому
    /// отправленному; ошибка одного не останавливает остальные.
    private func sendEach<Item>(_ items: [Item], encode: (Item) async throws -> OutgoingAttachment) async {
        guard !items.isEmpty else { return }
        processing = true
        defer { processing = false }
        var caption = takeCaption()
        var sent = 0
        // Несколько сразу — альбом: в ленте одна сетка, у получателя одно уведомление.
        let albumId = items.count > 1 ? UUID().uuidString : nil
        for item in items {
            do {
                store.send(attachment: try await encode(item), caption: caption, albumId: albumId)
                caption = ""
                sent += 1
            } catch {
                mediaError = error.localizedDescription
            }
        }
        // Ничего не ушло — подпись возвращается в поле, а не теряется.
        if !caption.isEmpty, store.draft.isEmpty { store.draft = caption }
        if sent > 0 { sentCount += 1 }
    }

    private static func encodeAsset(_ asset: PHAsset) async throws -> OutgoingAttachment {
        if asset.mediaType == .video {
            return try await MediaEncoder.video(PhotoLibrary.video(for: asset))
        }
        return try await MediaEncoder.image(PhotoLibrary.image(for: asset))
    }

    private static func encodeCaptured(_ result: CameraPicker.Result) async throws -> OutgoingAttachment {
        switch result {
        case .image(let image): return try await MediaEncoder.image(image)
        case .video(let url): return try await MediaEncoder.video(at: url)
        }
    }

    private static func encodePicked(_ item: PhotosPickerItem) async throws -> OutgoingAttachment {
        if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
            guard let movie = try await item.loadTransferable(type: PickedMovie.self) else {
                throw MediaEncoder.EncodeError.cannotOpen(L("Не удалось открыть видео"))
            }
            return try await MediaEncoder.video(at: movie.url)
        }
        guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
            throw MediaEncoder.EncodeError.cannotOpen(L("Не удалось открыть фото"))
        }
        return try await MediaEncoder.image(image)
    }

    /// Файл из «Файлов»: ссылка с ограниченным доступом — открываем на время чтения.
    private static func encodeFile(_ url: URL) async throws -> OutgoingAttachment {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        if UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) == true {
            return try await MediaEncoder.video(at: url)
        }
        let data = try Data(contentsOf: url)
        guard let image = UIImage(data: data) else {
            throw MediaEncoder.EncodeError.cannotOpen(L("Не удалось открыть фото"))
        }
        return try await MediaEncoder.image(image)
    }

    /// Текст из поля уходит подписью к фото/видео.
    private func takeCaption() -> String {
        let text = store.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        store.draft = ""
        return String(text.prefix(store.maxLength))
    }
}

/// Столбики «волны» для записи и голосовых.
struct WaveformBars: View {
    var levels: [CGFloat]
    var progress: Double
    var tint: Color

    var body: some View {
        GeometryReader { geometry in
            let count = max(levels.count, 1)
            let spacing: CGFloat = 2
            let width = max(2, (geometry.size.width - spacing * CGFloat(count - 1)) / CGFloat(count))
            HStack(alignment: .center, spacing: spacing) {
                ForEach(Array(levels.enumerated()), id: \.offset) { index, level in
                    Capsule()
                        .fill(Double(index) / Double(count) <= progress ? tint : tint.opacity(0.35))
                        .frame(width: width, height: max(3, geometry.size.height * level))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
        .accessibilityHidden(true)
    }
}

/// Камера: фото или видео.
struct CameraPicker: UIViewControllerRepresentable {
    enum Result {
        case image(UIImage)
        case video(URL)
    }

    var onPick: (Result) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoMaximumDuration = 60
        picker.videoQuality = .typeMedium
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let url = info[.mediaURL] as? URL {
                parent.onPick(.video(url))
            } else if let image = info[.originalImage] as? UIImage {
                parent.onPick(.image(image))
            }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            parent.dismiss()
        }
    }
}
