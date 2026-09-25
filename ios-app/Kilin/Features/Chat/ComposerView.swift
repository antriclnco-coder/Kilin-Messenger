import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/// Панель ввода — навигационный слой, поэтому на стекле.
/// Скрепка, поле и кнопка «микрофон ↔ отправить» — в одном
/// GlassEffectContainer, кнопка морфится через glassEffectID.
struct ComposerView: View {
    @Bindable var store: ChatStore
    var isGroup: Bool

    @Environment(ThemeStore.self) private var themes
    private var accent: Color { themes.current.accentColor }

    @State private var recorder = VoiceRecorder()
    @State private var smartReplies = SmartReplyModel()
    @State private var photoItem: PhotosPickerItem?
    @State private var showPhotoPicker = false
    @State private var showCamera = false
    @State private var processing = false
    @State private var sentCount = 0
    @State private var mediaError: String?
    @State private var showSchedule = false
    @State private var showScheduled = false
    @FocusState private var focused: Bool
    @Namespace private var glass

    private var hasText: Bool {
        !store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(spacing: 8) {
            if let reply = store.replyTo {
                GlassBanner {
                    contextLine(
                        icon: "arrowshape.turn.up.left",
                        title: "Ответ \(reply.sender == SupportAccount.username ? SupportAccount.displayName : reply.sender)",
                        text: reply.previewText
                    ) { store.replyTo = nil }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let editing = store.editing {
                GlassBanner {
                    contextLine(icon: "pencil", title: "Редактирование", text: editing.previewText) {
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
                    contextLine(icon: "clock.badge.checkmark", title: "Отложено", text: notice) {
                        store.notice = nil
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: notice) {
                    try? await Task.sleep(for: .seconds(3))
                    withAnimation { if store.notice == notice { store.notice = nil } }
                }
            }
            if let mediaError {
                GlassBanner {
                    contextLine(icon: "exclamationmark.triangle", title: "Не удалось отправить", text: mediaError) {
                        self.mediaError = nil
                    }
                }
            }

            if !smartReplies.suggestions.isEmpty, !hasText, store.editing == nil, !recorder.isRecording {
                smartReplyRow
            }

            GlassEffectContainer(spacing: 10) {
                HStack(alignment: .bottom, spacing: 10) {
                    if recorder.isRecording {
                        recordingControls
                    } else {
                        inputControls
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .animation(.snappy, value: store.replyTo?.id)
        .animation(.snappy, value: store.editing?.id)
        .animation(.bouncy, value: hasText)
        .animation(.snappy, value: recorder.isRecording)
        .animation(.snappy, value: store.scheduled)
        .animation(.snappy, value: store.notice)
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
        .onChange(of: store.editing?.id) { _, id in
            if id != nil { focused = true }
        }
        .onChange(of: store.replyTo?.id) { _, id in
            if id != nil { focused = true }
        }
        .photosPicker(
            isPresented: $showPhotoPicker,
            selection: $photoItem,
            matching: .any(of: [.images, .videos]),
            preferredItemEncoding: .compatible
        )
        .onChange(of: photoItem) { _, item in
            guard let item else { return }
            photoItem = nil
            Task { await sendPicked(item) }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { result in
                Task { await sendCaptured(result) }
            }
            .ignoresSafeArea()
        }
        .sensoryFeedback(.success, trigger: sentCount)
        .task(id: store.timeline.last?.id) {
            await smartReplies.update(for: store.timeline, isGroup: isGroup)
        }
    }

    // MARK: Поле ввода

    @ViewBuilder
    private var inputControls: some View {
        Menu {
            Button("Фото или видео", systemImage: "photo.on.rectangle") { showPhotoPicker = true }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Камера", systemImage: "camera") { showCamera = true }
            }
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
        .foregroundStyle(.primary)
        .glassEffect(.regular.interactive(), in: .circle)
        .glassEffectID("attach", in: glass)
        .disabled(processing || store.editing != nil)
        .accessibilityLabel("Прикрепить")

        TextField(store.editing == nil ? "Сообщение" : "Новый текст", text: $store.draft, axis: .vertical)
            .lineLimit(1...6)
            .focused($focused)
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
            .frame(minHeight: 44)
            .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
            .glassEffectID("field", in: glass)
            .onSubmit { send() }

        if hasText || store.editing != nil {
            Button(action: send) {
                Image(systemName: store.editing == nil ? "arrow.up" : "checkmark")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(.white)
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
            .disabled(!hasText)
            .opacity(hasText ? 1 : 0.5)
            .accessibilityLabel(store.editing == nil ? "Отправить" : "Сохранить")
            .keyboardShortcut(.return, modifiers: .command)
        } else {
            Button {
                Task { await startRecording() }
            } label: {
                Image(systemName: "mic")
                    .font(.system(size: 18, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .glassEffect(.regular.interactive(), in: .circle)
            .glassEffectID("action", in: glass)
            .accessibilityLabel("Записать голосовое")
        }
    }

    // MARK: Запись голосового

    @ViewBuilder
    private var recordingControls: some View {
        Button {
            recorder.cancel()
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
            Text(Formatters.duration(recorder.duration))
                .font(.body.monospacedDigit())
            WaveformBars(levels: recorder.levels, progress: 1, tint: accent)
                .frame(height: 24)
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, minHeight: 44)
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
        .glassEffectID("field", in: glass)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Идёт запись, \(Formatters.duration(recorder.duration))")

        Button {
            finishRecording()
        } label: {
            Image(systemName: "arrow.up")
                .font(.system(size: 18, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(accent).interactive(), in: .circle)
        .glassEffectID("action", in: glass)
        .accessibilityLabel("Отправить голосовое")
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
        if store.scheduled.count == 1 { return "Отложенное — \(Formatters.scheduleStamp(first.date))" }
        return "Отложенных: \(store.scheduled.count), ближайшее \(Formatters.scheduleStamp(first.date))"
    }

    // MARK: Отправка

    private func send() {
        guard hasText else { return }
        store.sendText()
        sentCount += 1
        smartReplies.suggestions = []
    }

    private func startRecording() async {
        focused = false
        VoicePlayer.shared.stop()
        if !(await recorder.start()) {
            mediaError = "Нет доступа к микрофону — разрешите его в Настройках"
        }
    }

    private func finishRecording() {
        guard let url = recorder.stop() else { return }
        do {
            store.send(attachment: try MediaEncoder.voice(at: url))
            sentCount += 1
        } catch {
            mediaError = error.localizedDescription
        }
    }

    private func sendPicked(_ item: PhotosPickerItem) async {
        processing = true
        defer { processing = false }
        do {
            let isMovie = item.supportedContentTypes.contains { $0.conforms(to: .movie) }
            if isMovie {
                guard let movie = try await item.loadTransferable(type: PickedMovie.self) else {
                    mediaError = "Не удалось открыть видео"
                    return
                }
                store.send(attachment: try await MediaEncoder.video(at: movie.url), caption: takeCaption())
            } else {
                let data = try await item.loadTransferable(type: Data.self)
                guard let data, let image = UIImage(data: data) else {
                    mediaError = "Не удалось открыть фото"
                    return
                }
                store.send(attachment: try await MediaEncoder.image(image), caption: takeCaption())
            }
            sentCount += 1
        } catch {
            mediaError = error.localizedDescription
        }
    }

    private func sendCaptured(_ result: CameraPicker.Result) async {
        processing = true
        defer { processing = false }
        do {
            switch result {
            case .image(let image):
                store.send(attachment: try await MediaEncoder.image(image), caption: takeCaption())
            case .video(let url):
                store.send(attachment: try await MediaEncoder.video(at: url), caption: takeCaption())
            }
            sentCount += 1
        } catch {
            mediaError = error.localizedDescription
        }
    }

    /// Текст из поля уходит подписью к фото/видео.
    private func takeCaption() -> String {
        let text = store.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        store.draft = ""
        return String(text.prefix(Palette.maxMessageLength))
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
