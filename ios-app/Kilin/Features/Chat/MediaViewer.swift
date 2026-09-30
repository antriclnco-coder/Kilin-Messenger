import SwiftUI
import AVKit

/// Полноэкранный просмотр фото и видео. Контролы поверх медиа —
/// прозрачное стекло (.clear) с затемнением, как советует HIG.
struct MediaViewer: View {
    var message: Message
    /// В листалке альбома видео играет только на текущей странице.
    var isActive = true
    /// «2 из 5» — место в альбоме.
    var position: String?
    @Environment(\.dismiss) private var dismiss

    @State private var fileURL: URL?
    @State private var image: UIImage?
    @State private var player: AVPlayer?
    @State private var failed = false
    @State private var scale: CGFloat = 1
    @State private var lastScale: CGFloat = 1
    @State private var dragY: CGFloat = 0
    @State private var controlsVisible = true
    @State private var saved = false

    var body: some View {
        ZStack {
            Color.black
                .opacity(1 - min(0.6, abs(dragY) / 400))
                .ignoresSafeArea()

            content
                // Фото чуть уменьшается, пока его тянут вниз, — закрытие читается как «отпускание».
                .scaleEffect(1 - min(0.12, abs(dragY) / 2000))
                .offset(y: dragY)
                .onTapGesture { withAnimation(Self.motion) { controlsVisible.toggle() } }

            if controlsVisible {
                controls
                    .transition(.opacity)
            }
        }
        .statusBarHidden(!controlsVisible)
        .task { await load() }
        .onDisappear { player?.pause() }
        .onChange(of: isActive) { _, active in
            if active { player?.play() } else { player?.pause() }
        }
        .sensoryFeedback(.success, trigger: saved)
    }

    @ViewBuilder
    private var content: some View {
        if let player {
            VideoPlayer(player: player)
                .ignoresSafeArea()
                .gesture(dismissDrag)
        } else if let image {
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                .scaleEffect(scale)
                .gesture(
                    MagnifyGesture()
                        .onChanged { value in scale = max(1, min(5, lastScale * value.magnification)) }
                        .onEnded { _ in
                            lastScale = scale
                            if scale < 1.05 { withAnimation(Self.motion) { scale = 1; lastScale = 1 } }
                        }
                )
                .simultaneousGesture(dismissDrag, including: scale == 1 ? .all : .subviews)
                .onTapGesture(count: 2) {
                    withAnimation(Self.motion) {
                        scale = scale > 1 ? 1 : 2.5
                        lastScale = scale
                    }
                }
                .accessibilityLabel("Фото")
        } else if failed {
            ContentUnavailableView("Не удалось загрузить", systemImage: "exclamationmark.triangle")
                .foregroundStyle(.white)
        } else {
            ProgressView().tint(.white)
        }
    }

    /// Приближение, показ и скрытие контролов — ровная пружина без отскока.
    private static let motion = Animation.smooth(duration: 0.3)
    /// Возврат фото на место после недотянутого закрытия.
    private static let release = Animation.spring(duration: 0.38, bounce: 0.1)

    private var dismissDrag: some Gesture {
        DragGesture(minimumDistance: 20)
            .onChanged { value in
                if abs(value.translation.height) > abs(value.translation.width) { dragY = value.translation.height }
            }
            .onEnded { value in
                // Закрываем и по расстоянию, и по «броску»: резкий короткий взмах
                // тоже закрывает, медленное недотягивание — возвращает на место.
                if abs(value.translation.height) > 140 || abs(value.predictedEndTranslation.height) > 420 {
                    dismiss()
                } else {
                    withAnimation(Self.release) { dragY = 0 }
                }
            }
    }

    private var controls: some View {
        VStack {
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    viewerButton("xmark", label: L("Закрыть")) { dismiss() }
                    Spacer()
                    if let position {
                        Text(position)
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(.white)
                            .padding(.horizontal, 12)
                            .frame(height: 32)
                            .glassEffect(.clear, in: .capsule)
                        Spacer()
                    }
                    if let fileURL {
                        ShareLink(item: fileURL) {
                            Image(systemName: "square.and.arrow.up")
                                .font(.system(size: 17, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 44, height: 44)
                        }
                        .glassEffect(.clear.interactive(), in: .circle)
                        .accessibilityLabel("Поделиться")

                        viewerButton(saved ? "checkmark" : "arrow.down.to.line", label: L("Сохранить в Фото")) {
                            save(fileURL)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .background(
                LinearGradient(colors: [.black.opacity(0.35), .clear], startPoint: .top, endPoint: .bottom)
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            )

            Spacer()

            if !message.text.isEmpty {
                Text(message.text)
                    .foregroundStyle(.white)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.black.opacity(0.35))
                    .glassEffect(.clear, in: .rect(cornerRadius: 18))
                    .padding(16)
            }
        }
    }

    private func viewerButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.plain)
        .glassEffect(.clear.interactive(), in: .circle)
        .accessibilityLabel(label)
    }

    private func load() async {
        do {
            let url = try await MediaStore.shared.file(for: message)
            fileURL = url
            if message.attachment?.kind == .video {
                let player = AVPlayer(url: url)
                self.player = player
                if isActive { player.play() }
            } else {
                image = UIImage(contentsOfFile: url.path)
            }
            failed = image == nil && player == nil
        } catch {
            failed = true
        }
    }

    private func save(_ url: URL) {
        if message.attachment?.kind == .video {
            UISaveVideoAtPathToSavedPhotosAlbum(url.path, nil, nil, nil)
        } else if let image {
            UIImageWriteToSavedPhotosAlbum(image, nil, nil, nil)
        }
        saved = true
    }
}

/// Альбом в полноэкранном просмотре: листание вбок между фото и видео.
struct MediaPager: View {
    var items: [Message]
    @State private var selection: String

    init(items: [Message], selected: String) {
        self.items = items
        _selection = State(initialValue: selected)
    }

    var body: some View {
        if items.count <= 1, let only = items.first {
            MediaViewer(message: only)
        } else {
            TabView(selection: $selection) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    MediaViewer(
                        message: item,
                        isActive: selection == item.id,
                        position: L("%@ из %@", "\(index + 1)", "\(items.count)")
                    )
                    .tag(item.id)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .background(Color.black)
            .ignoresSafeArea()
        }
    }
}

/// Что открыть в просмотре: сообщение и, если оно из альбома, соседей.
struct MediaSelection: Identifiable {
    var items: [Message]
    var selected: String
    var id: String { selected }
}
