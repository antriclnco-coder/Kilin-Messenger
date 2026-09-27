import AVFoundation
import Observation

/// Запись голосовых: AAC .m4a моно ~32 кбит/с (2–3 минуты влезают в лимит сервера).
@MainActor
@Observable
final class VoiceRecorder {
    static let maxDuration: TimeInterval = 180

    private(set) var isRecording = false
    private(set) var duration: TimeInterval = 0
    /// Последние уровни громкости 0…1 для «волны».
    private(set) var levels: [CGFloat] = []

    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var fileURL: URL?

    func start() async -> Bool {
        let granted = await AVAudioApplication.requestRecordPermission()
        guard granted else { return false }

        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
            try session.setActive(true)
        } catch {
            return false
        }

        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 24_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 32_000,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ]
        guard let recorder = try? AVAudioRecorder(url: url, settings: settings) else { return false }
        recorder.isMeteringEnabled = true
        guard recorder.record() else { return false }

        self.recorder = recorder
        fileURL = url
        levels = []
        duration = 0
        isRecording = true
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        return true
    }

    private func tick() {
        guard let recorder, isRecording else { return }
        recorder.updateMeters()
        let power = recorder.averagePower(forChannel: 0) // -160…0 дБ
        let level = CGFloat(max(0, min(1, (power + 50) / 50)))
        levels.append(level)
        if levels.count > 40 { levels.removeFirst(levels.count - 40) }
        duration = recorder.currentTime
        if duration >= Self.maxDuration { _ = stop() }
    }

    /// Остановить и вернуть файл (nil — слишком короткое).
    func stop() -> URL? {
        timer?.invalidate()
        timer = nil
        let recorded = recorder?.currentTime ?? duration
        recorder?.stop()
        recorder = nil
        isRecording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        guard recorded >= 0.7 else {
            if let fileURL { try? FileManager.default.removeItem(at: fileURL) }
            return nil
        }
        return fileURL
    }

    func cancel() {
        _ = stop()
        if let fileURL { try? FileManager.default.removeItem(at: fileURL) }
        fileURL = nil
    }
}

/// Проигрывание голосовых: одно за раз, скорость 1× / 1.5× / 2×.
@MainActor
@Observable
final class VoicePlayer: NSObject, AVAudioPlayerDelegate {
    static let shared = VoicePlayer()

    private(set) var currentId: String?
    private(set) var isPlaying = false
    private(set) var progress: Double = 0
    private(set) var duration: TimeInterval = 0
    var rate: Float = 1

    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var timer: Timer?

    func toggle(id: String, url: URL) {
        if currentId == id, let player {
            if player.isPlaying {
                player.pause()
                isPlaying = false
            } else {
                player.play()
                isPlaying = true
            }
            return
        }
        stop()
        RoundVideoPlayer.shared.stop()
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
            let player = try AVAudioPlayer(contentsOf: url)
            player.enableRate = true
            player.rate = rate
            player.delegate = self
            player.play()
            self.player = player
            currentId = id
            duration = player.duration
            isPlaying = true
            timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self, let player = self.player, player.duration > 0 else { return }
                    self.progress = player.currentTime / player.duration
                }
            }
        } catch {
            stop()
        }
    }

    /// Перемотка текущего голосового: `fraction` — доля от 0 до 1.
    func seek(to fraction: Double) {
        guard let player, player.duration > 0 else { return }
        let clamped = min(max(fraction, 0), 1)
        player.currentTime = player.duration * clamped
        progress = clamped
    }

    func cycleRate() {
        rate = rate == 1 ? 1.5 : (rate == 1.5 ? 2 : 1)
        player?.rate = rate
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        player?.stop()
        player = nil
        currentId = nil
        isPlaying = false
        progress = 0
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.stop() }
    }
}
