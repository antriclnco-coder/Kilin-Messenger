import AVFoundation
import SwiftUI

/// Видеосообщение («кружок») в ленте, как в Telegram: круг с первым кадром,
/// нажатие — играет прямо в ленте со звуком, кольцо показывает прогресс.
struct RoundVideoView: View {
    var message: Message
    var theme: ChatTheme

    static let diameter: CGFloat = 220

    @State private var poster: UIImage?
    @State private var duration: TimeInterval?
    @State private var loading = false
    @State private var failed = false

    init(message: Message, theme: ChatTheme) {
        self.message = message
        self.theme = theme
        _poster = State(initialValue: MediaStore.shared.cachedImage(for: message))
    }

    private var player: RoundVideoPlayer { RoundVideoPlayer.shared }
    private var isCurrent: Bool { player.currentId == message.id }

    var body: some View {
        Button {
            Task { await toggle() }
        } label: {
            ZStack {
                Circle().fill(Color(.tertiarySystemFill))
                if let poster {
                    Image(uiImage: poster)
                        .resizable()
                        .scaledToFill()
                        .transition(.opacity)
                }
                if isCurrent, let avPlayer = player.player {
                    PlayerLayerView(player: avPlayer)
                }
                if loading || (poster == nil && !failed) {
                    ProgressView()
                } else if failed {
                    Image(systemName: "arrow.clockwise")
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(width: 52, height: 52)
                        .glassEffect(.clear.interactive(), in: .circle)
                } else if !isCurrent || !player.isPlaying {
                    Image(systemName: "play.fill")
                        .font(.title2)
                        .foregroundStyle(.white)
                        .frame(width: 52, height: 52)
                        .glassEffect(.clear.interactive(), in: .circle)
                }
            }
            .frame(width: Self.diameter, height: Self.diameter)
            .clipShape(.circle)
            .overlay {
                if isCurrent {
                    Circle()
                        .trim(from: 0, to: player.progress)
                        .stroke(theme.accentColor, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                        .padding(2)
                }
            }
            .overlay(alignment: .bottomLeading) {
                Text(timeLabel)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(.black.opacity(0.4), in: .capsule)
                    .padding(.leading, 18)
                    .padding(.bottom, 14)
                    .contentTransition(.numericText())
            }
            .contentShape(.circle)
            .animation(.easeOut(duration: 0.2), value: poster == nil)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isCurrent && player.isPlaying ? L("Пауза") : L("Видеосообщение, воспроизвести"))
        .task(id: message.id) { await prepare() }
    }

    private var timeLabel: String {
        if isCurrent, player.duration > 0 {
            return Formatters.duration(player.duration * (1 - player.progress))
        }
        return duration.map(Formatters.duration) ?? "–:––"
    }

    /// Кружки небольшие: файл берём сразу — ради первого кадра и длительности.
    private func prepare() async {
        guard let url = try? await MediaStore.shared.file(for: message) else {
            failed = poster == nil
            return
        }
        failed = false
        if poster == nil {
            poster = await MediaStore.shared.videoPoster(for: message)
        } else if let poster {
            // Своё после подтверждения сервером получило новый id — кадр уже есть.
            MediaStore.shared.remember(poster, for: message)
        }
        duration = try? await AVURLAssetDuration.seconds(url)
    }

    private func toggle() async {
        loading = true
        failed = false
        defer { loading = false }
        do {
            let url = try await MediaStore.shared.file(for: message)
            player.toggle(id: message.id, url: url)
        } catch {
            failed = true
        }
    }
}

/// Проигрывание кружков: одно за раз, со звуком; голосовое останавливает.
@MainActor
@Observable
final class RoundVideoPlayer {
    static let shared = RoundVideoPlayer()

    private(set) var currentId: String?
    private(set) var player: AVPlayer?
    private(set) var isPlaying = false
    private(set) var progress: Double = 0
    private(set) var duration: TimeInterval = 0

    @ObservationIgnored private var timeObserver: Any?
    @ObservationIgnored private var endObserver: NSObjectProtocol?

    func toggle(id: String, url: URL) {
        if currentId == id, let player {
            if isPlaying { player.pause() } else { player.play() }
            isPlaying.toggle()
            return
        }
        stop()
        VoicePlayer.shared.stop()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        try? AVAudioSession.sharedInstance().setActive(true)

        let player = AVPlayer(url: url)
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 30),
            queue: .main
        ) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self, let item = self.player?.currentItem else { return }
                let total = item.duration.seconds
                guard total.isFinite, total > 0 else { return }
                self.duration = total
                self.progress = min(max(time.seconds / total, 0), 1)
            }
        }
        endObserver = NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification,
            object: player.currentItem,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop() }
        }
        self.player = player
        currentId = id
        progress = 0
        duration = 0
        isPlaying = true
        player.play()
    }

    func stop() {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        timeObserver = nil
        endObserver = nil
        player?.pause()
        player = nil
        currentId = nil
        isPlaying = false
        progress = 0
    }
}

/// Картинка AVPlayer в круге кружка.
private struct PlayerLayerView: UIViewRepresentable {
    var player: AVPlayer

    func makeUIView(context: Context) -> PlayerView {
        let view = PlayerView()
        view.playerLayer.videoGravity = .resizeAspectFill
        view.playerLayer.player = player
        return view
    }

    func updateUIView(_ view: PlayerView, context: Context) {
        if view.playerLayer.player !== player { view.playerLayer.player = player }
    }

    final class PlayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}
