import SwiftUI
import AVKit

/// Полноэкранный просмотр фото и видео. Контролы поверх медиа —
/// прозрачное стекло (.clear) с затемнением, как советует HIG.
struct MediaViewer: View {
    var message: Message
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
                .offset(y: dragY)
                .onTapGesture { withAnimation(.snappy) { controlsVisible.toggle() } }

            if controlsVisible {
                controls
                    .transition(.opacity)
            }
        }
        .statusBarHidden(!controlsVisible)
        .task { await load() }
        .onDisappear { player?.pause() }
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
                            if scale < 1.05 { withAnimation(.snappy) { scale = 1; lastScale = 1 } }
                        }
                )
                .simultaneousGesture(dismissDrag, including: scale == 1 ? .all : .subviews)
                .onTapGesture(count: 2) {
                    withAnimation(.snappy) {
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

    private var dismissDrag: some Gesture {
        DragGesture(minimumDistance: 20)
            .onChanged { value in
                if abs(value.translation.height) > abs(value.translation.width) { dragY = value.translation.height }
            }
            .onEnded { value in
                if abs(value.translation.height) > 140 {
                    dismiss()
                } else {
                    withAnimation(.snappy) { dragY = 0 }
                }
            }
    }

    private var controls: some View {
        VStack {
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    viewerButton("xmark", label: "Закрыть") { dismiss() }
                    Spacer()
                    if let fileURL {
                        ShareLink(item: fileURL) {
                            Image(systemName: "square.and.arrow.up")
                                .font(.system(size: 17, weight: .semibold))
                                .foregroundStyle(.white)
                                .frame(width: 44, height: 44)
                        }
                        .glassEffect(.clear.interactive(), in: .circle)
                        .accessibilityLabel("Поделиться")

                        viewerButton(saved ? "checkmark" : "arrow.down.to.line", label: "Сохранить в Фото") {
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
                player.play()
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
