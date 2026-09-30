import SwiftUI
import AVFoundation

/// Голосовое в пузыре: кнопка, «волна» с прогрессом, длительность, скорость.
struct VoiceMessageView: View {
    var message: Message
    var own: Bool
    var theme: ChatTheme

    @State private var fileURL: URL?
    @State private var duration: TimeInterval?
    @State private var loading = false
    @State private var failed = false

    private var player: VoicePlayer { VoicePlayer.shared }
    private var isCurrent: Bool { player.currentId == message.id }
    private var tint: Color { theme.onBubble(own: own) }

    /// Псевдо-волна: сервер не хранит уровни, рисуем стабильный узор по id.
    /// Хэш FNV-1a, а не `hashValue`: тот случайный при каждом запуске,
    /// и волна у того же голосового менялась от запуска к запуску.
    private var levels: [CGFloat] {
        var seed = message.id.utf8.reduce(UInt64(14695981039346656037)) { ($0 ^ UInt64($1)) &* 1099511628211 }
        return (0..<32).map { _ in
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            return 0.25 + CGFloat((seed >> 33) % 75) / 100
        }
    }

    private var isPlaying: Bool { isCurrent && player.isPlaying }

    var body: some View {
        HStack(spacing: 10) {
            playButton

            VStack(alignment: .leading, spacing: 5) {
                SeekableWaveform(
                    levels: levels,
                    progress: isCurrent ? player.progress : 0,
                    tint: tint,
                    isEnabled: isCurrent
                ) { fraction in
                    player.seek(to: fraction)
                }
                .frame(width: 156, height: 24)

                HStack(spacing: 6) {
                    Text(timeLabel)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(tint.opacity(0.8))
                        .contentTransition(.numericText())
                    if isCurrent {
                        Button("\(player.rate.formatted())×") { player.cycleRate() }
                            .font(.caption2.weight(.bold).monospacedDigit())
                            .foregroundStyle(tint)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .background(tint.opacity(0.16), in: .capsule)
                            .buttonStyle(.plain)
                            .accessibilityLabel(L("Скорость %@", "\(player.rate.formatted())"))
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                .animation(.snappy, value: isCurrent)
            }
        }
        .padding(.vertical, 2)
        // Длительность видна сразу: голосовые маленькие, файл берём заранее.
        .task(id: message.id) { await prepare() }
    }

    /// Круглая кнопка: у своих — цвета текста пузыря с акцентной иконкой,
    /// у чужих — акцентная с белой, как в Telegram.
    private var playButton: some View {
        Button {
            Task { await toggle() }
        } label: {
            ZStack {
                Circle().fill(own ? tint : theme.accentColor)
                if loading {
                    ProgressView().tint(own ? theme.accentColor : .white)
                } else {
                    Image(systemName: failed ? "arrow.clockwise" : (isPlaying ? "pause.fill" : "play.fill"))
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(own ? theme.accentColor : .white)
                        // У «play» визуальный центр левее геометрического.
                        .offset(x: !failed && !isPlaying ? 1.5 : 0)
                        .contentTransition(.symbolEffect(.replace))
                }
            }
            .frame(width: 42, height: 42)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(failed ? L("Повторить загрузку") : (isPlaying ? L("Пауза") : L("Воспроизвести голосовое")))
    }

    private var timeLabel: String {
        if isCurrent, player.duration > 0 {
            return Formatters.duration(player.duration * player.progress)
        }
        return duration.map(Formatters.duration) ?? "–:––"
    }

    private func prepare() async {
        guard fileURL == nil else { return }
        guard let url = try? await MediaStore.shared.file(for: message) else { return }
        fileURL = url
        duration = try? await AVURLAssetDuration.seconds(url)
    }

    private func toggle() async {
        if fileURL == nil {
            loading = true
            failed = false
            defer { loading = false }
            do {
                let url = try await MediaStore.shared.file(for: message)
                fileURL = url
                duration = try? await AVURLAssetDuration.seconds(url)
            } catch {
                failed = true
                return
            }
        }
        if let fileURL { player.toggle(id: message.id, url: fileURL) }
    }
}

/// Волна голосового: прослушанная часть закрашивается плавно, а не
/// столбиками. Пока голосовое играет, по волне можно перемотать пальцем.
private struct SeekableWaveform: View {
    var levels: [CGFloat]
    var progress: Double
    var tint: Color
    var isEnabled: Bool
    var onSeek: (Double) -> Void

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            ZStack(alignment: .leading) {
                WaveformBars(levels: levels, progress: -1, tint: tint)
                WaveformBars(levels: levels, progress: 1, tint: tint)
                    .mask(alignment: .leading) {
                        Rectangle().frame(width: width * min(max(progress, 0), 1))
                    }
            }
            .contentShape(.rect)
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard isEnabled, width > 0 else { return }
                        onSeek(min(max(value.location.x / width, 0), 1))
                    },
                isEnabled: isEnabled
            )
        }
        .accessibilityHidden(true)
    }
}

enum AVURLAssetDuration {
    static func seconds(_ url: URL) async throws -> TimeInterval {
        let duration = try await AVURLAsset(url: url).load(.duration)
        return duration.seconds.isFinite ? duration.seconds : 0
    }
}
