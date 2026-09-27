import AVFoundation
import Observation
import SwiftUI
import UIKit

/// Запись видеосообщения («кружка»): фронтальная камера и микрофон, до минуты.
/// Файл потом режется квадратом и сжимается — `MediaEncoder.videoNote`.
@MainActor
@Observable
final class VideoNoteRecorder {
    static var maxDuration: TimeInterval { VideoNoteCapture.maxDuration }
    /// Короче — не отправляем: случайное касание, а не сообщение.
    static let minDuration: TimeInterval = 1

    /// Чем закончилась запись.
    enum Outcome {
        case file(URL)
        case tooShort
        case failed
    }

    private(set) var isRecording = false
    private(set) var duration: TimeInterval = 0

    /// Сессия захвата: видоискатель кружка (`VideoNotePreview`) показывает её.
    @ObservationIgnored let capture = VideoNoteCapture()
    /// Упёрлись в предел длительности — экран отправляет кружок сам.
    @ObservationIgnored var onLimit: (() -> Void)?
    @ObservationIgnored private var starting = false
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var startedAt: Date?

    /// Спросить доступ, включить камеру и дождаться, когда запись в файл
    /// реально пошла. false — нет доступа, камеры или запись не началась.
    func start() async -> Bool {
        guard !isRecording, !starting else { return false }
        starting = true
        defer { starting = false }
        guard await AVCaptureDevice.requestAccess(for: .video),
              await AVCaptureDevice.requestAccess(for: .audio),
              let device = await capture.prepare()
        else {
            capture.shutdown()
            return false
        }
        // Угол записи под то, как держат устройство (портрет — 90°).
        let rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
            .videoRotationAngleForHorizonLevelCapture
        guard await capture.startRecording(rotation: rotation) else {
            capture.shutdown()
            return false
        }
        duration = 0
        startedAt = .now
        isRecording = true
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        return true
    }

    private func tick() {
        guard isRecording, let startedAt else { return }
        duration = min(Date.now.timeIntervalSince(startedAt), Self.maxDuration)
        if duration >= Self.maxDuration { onLimit?() }
    }

    /// Остановить запись и получить файл.
    func stop() async -> Outcome {
        guard isRecording else { return .failed }
        timer?.invalidate()
        timer = nil
        isRecording = false
        let recorded = startedAt.map { Date.now.timeIntervalSince($0) } ?? 0
        startedAt = nil
        let url = await capture.stopRecording()
        capture.shutdown()
        guard let url else { return recorded < Self.minDuration ? .tooShort : .failed }
        guard recorded >= Self.minDuration else {
            try? FileManager.default.removeItem(at: url)
            return .tooShort
        }
        return .file(url)
    }

    func cancel() {
        guard isRecording else { return }
        Task {
            if case .file(let url) = await stop() { try? FileManager.default.removeItem(at: url) }
        }
    }
}

/// Сессия захвата кружка на своей очереди: startRunning/stopRunning блокируют поток.
///
/// Запись в файл начинается не сразу после `startRecording`, а когда придёт
/// `didStartRecordingTo`. Остановка до этого момента не присылает
/// `didFinishRecordingTo`, поэтому и начало, и конец ждём с таймаутом —
/// ожидание не может повиснуть навсегда и сломать следующие записи.
final class VideoNoteCapture: NSObject, AVCaptureFileOutputRecordingDelegate, @unchecked Sendable {
    static let maxDuration: TimeInterval = 60

    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "kilin.video-note")
    private let output = AVCaptureMovieFileOutput()
    private var device: AVCaptureDevice?
    private var configured = false
    /// Номер текущей записи: колбэки и таймауты старой записи новую не трогают.
    private var generation = 0
    /// Файл текущей записи, пока она не закончилась.
    private var activeURL: URL?
    private var startWaiter: CheckedContinuation<Bool, Never>?
    private var stopWaiter: CheckedContinuation<URL?, Never>?
    /// Файл, записанный без ожидающего (запись сама упёрлась в предел).
    private var finished: URL?

    /// Настроить и запустить сессию; вернёт камеру, если всё готово.
    func prepare() async -> AVCaptureDevice? {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                if !configured { configure() }
                if configured, !session.isRunning { session.startRunning() }
                continuation.resume(returning: configured && session.isRunning ? device : nil)
            }
        }
    }

    private func configure() {
        guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front),
              let video = try? AVCaptureDeviceInput(device: camera)
        else { return }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        // Кружок всё равно уходит 480×480 — 720p хватает с запасом.
        if session.canSetSessionPreset(.hd1280x720) {
            session.sessionPreset = .hd1280x720
        } else {
            session.sessionPreset = .medium
        }
        guard session.canAddInput(video) else { return }
        session.addInput(video)
        if let mic = AVCaptureDevice.default(for: .audio),
           let audio = try? AVCaptureDeviceInput(device: mic),
           session.canAddInput(audio) {
            session.addInput(audio)
        }
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.maxRecordedDuration = CMTime(seconds: Self.maxDuration, preferredTimescale: 600)
        device = camera
        configured = true
    }

    /// Начать запись и дождаться, когда она реально пошла (до 3 с).
    func startRecording(rotation: CGFloat) async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                // Прошлая запись ещё не закрылась — не наслаиваем новую.
                guard session.isRunning, !output.isRecording, activeURL == nil else {
                    continuation.resume(returning: false)
                    return
                }
                if let connection = output.connection(with: .video) {
                    if connection.isVideoRotationAngleSupported(rotation) {
                        connection.videoRotationAngle = rotation
                    }
                    // Как в видоискателе: фронтальная камера — зеркалом.
                    if connection.isVideoMirroringSupported {
                        connection.automaticallyAdjustsVideoMirroring = false
                        connection.isVideoMirrored = true
                    }
                }
                generation += 1
                let current = generation
                finished = nil
                startWaiter = continuation
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("round-\(UUID().uuidString).mov")
                activeURL = url
                output.startRecording(to: url, recordingDelegate: self)
                queue.asyncAfter(deadline: .now() + 3) { [self] in
                    guard generation == current, let waiter = startWaiter else { return }
                    // Камера так и не начала писать — сдаёмся и убираем хвосты.
                    startWaiter = nil
                    if output.isRecording { output.stopRecording() }
                    activeURL = nil
                    waiter.resume(returning: false)
                }
            }
        }
    }

    /// Остановить запись и дождаться файла (до 5 с). nil — файла нет.
    func stopRecording() async -> URL? {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                guard activeURL != nil else {
                    continuation.resume(returning: finished)
                    finished = nil
                    return
                }
                let current = generation
                stopWaiter = continuation
                output.stopRecording()
                queue.asyncAfter(deadline: .now() + 5) { [self] in
                    guard generation == current, let waiter = stopWaiter else { return }
                    stopWaiter = nil
                    if let url = activeURL { try? FileManager.default.removeItem(at: url) }
                    activeURL = nil
                    waiter.resume(returning: nil)
                }
            }
        }
    }

    func shutdown() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL: URL, from connections: [AVCaptureConnection]) {
        queue.async { [self] in
            guard fileURL == activeURL, let waiter = startWaiter else { return }
            startWaiter = nil
            waiter.resume(returning: true)
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo outputFileURL: URL, from connections: [AVCaptureConnection], error: Error?) {
        // Предел длительности — тоже «ошибка», но файл при этом цел.
        let intact = error == nil
            || (error as NSError?)?.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool == true
        if !intact { try? FileManager.default.removeItem(at: outputFileURL) }
        let url = intact ? outputFileURL : nil
        queue.async { [self] in
            guard outputFileURL == activeURL else {
                // Запись, от которой уже отказались по таймауту.
                if let url { try? FileManager.default.removeItem(at: url) }
                return
            }
            activeURL = nil
            if let waiter = startWaiter {
                // Закончилась, так и не начавшись.
                startWaiter = nil
                waiter.resume(returning: false)
            }
            if let waiter = stopWaiter {
                stopWaiter = nil
                waiter.resume(returning: url)
            } else {
                finished = url
            }
        }
    }
}

/// Живой видоискатель кружка.
struct VideoNotePreview: UIViewRepresentable {
    var session: AVCaptureSession

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {}

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        private var rotation: AVCaptureDevice.RotationCoordinator?

        override func layoutSubviews() {
            super.layoutSubviews()
            // Картинка ровно при любом положении устройства.
            if rotation == nil,
               let device = previewLayer.session?.inputs
                .compactMap({ ($0 as? AVCaptureDeviceInput)?.device })
                .first(where: { $0.hasMediaType(.video) }) {
                rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
            }
            if let rotation, let connection = previewLayer.connection {
                let angle = rotation.videoRotationAngleForHorizonLevelPreview
                if connection.isVideoRotationAngleSupported(angle) { connection.videoRotationAngle = angle }
            }
        }
    }
}
