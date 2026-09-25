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

    var body: some View {
        HStack(spacing: 10) {
            Button {
                Task { await toggle() }
            } label: {
                ZStack {
                    Circle().fill(own ? tint.opacity(0.25) : theme.accentColor)
                    if loading {
                        ProgressView().tint(own ? tint : .white)
                    } else {
                        Image(systemName: failed ? "exclamationmark" : (isCurrent && player.isPlaying ? "pause.fill" : "play.fill"))
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(own ? tint : .white)
                            .contentTransition(.symbolEffect(.replace))
                    }
                }
                .frame(width: 40, height: 40)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isCurrent && player.isPlaying ? "Пауза" : "Воспроизвести голосовое")

            VStack(alignment: .leading, spacing: 4) {
                WaveformBars(levels: levels, progress: isCurrent ? player.progress : 0, tint: tint)
                    .frame(width: 150, height: 26)
                HStack(spacing: 8) {
                    Text(timeLabel)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(tint.opacity(0.85))
                    if isCurrent {
                        Button("\(player.rate.formatted())×") { player.cycleRate() }
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(tint)
                            .buttonStyle(.plain)
                            .accessibilityLabel("Скорость")
                    }
                }
            }
        }
        .padding(.vertical, 2)
    }

    private var timeLabel: String {
        if isCurrent, player.duration > 0 {
            return Formatters.duration(player.duration * (1 - player.progress))
        }
        return duration.map(Formatters.duration) ?? "0:00"
    }

    private func toggle() async {
        if fileURL == nil {
            loading = true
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

enum AVURLAssetDuration {
    static func seconds(_ url: URL) async throws -> TimeInterval {
        let duration = try await AVURLAsset(url: url).load(.duration)
        return duration.seconds.isFinite ? duration.seconds : 0
    }
}
