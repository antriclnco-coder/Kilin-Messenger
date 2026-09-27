import AVFoundation
import Observation
import os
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

    /// Сессия захвата.
    @ObservationIgnored let capture = VideoNoteCapture()
    /// Видоискатель кружка (`VideoNotePreview`). Подключается к сессии один
    /// раз, до первой записи: подключение посреди записи — это смена
    /// конфигурации сессии, и камера обрывает файл
    /// (`AVError.sessionConfigurationChanged`) — кружок уходил «на 0 секунд».
    @ObservationIgnored private(set) var previewLayer: AVCaptureVideoPreviewLayer?
    /// Запись кончилась сама (предел длительности или камера её оборвала) —
    /// экран завершает кружок: отправляет или показывает ошибку.
    @ObservationIgnored var onAutoStop: (() -> Void)?
    @ObservationIgnored private var autoStopSent = false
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
              await AVCaptureDevice.requestAccess(for: .audio)
        else { return false }
        if previewLayer == nil {
            let layer = AVCaptureVideoPreviewLayer(session: capture.session)
            layer.videoGravity = .resizeAspectFill
            previewLayer = layer
        }
        guard let device = await capture.prepare() else {
            capture.shutdown()
            return false
        }
        // Угол записи под то, как держат устройство (портрет — 90°).
        let rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
            .videoRotationAngleForHorizonLevelCapture
        let started = await capture.startRecording(rotation: rotation) { [weak self] in
            Task { @MainActor in self?.autoStop() }
        }
        guard started else {
            capture.shutdown()
            return false
        }
        duration = 0
        startedAt = .now
        autoStopSent = false
        isRecording = true
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        return true
    }

    private func tick() {
        guard isRecording, let startedAt else { return }
        duration = min(Date.now.timeIntervalSince(startedAt), Self.maxDuration)
        if duration >= Self.maxDuration { autoStop() }
    }

    /// Предел и обрыв могут прийти почти вместе — экрану сообщаем один раз.
    private func autoStop() {
        guard isRecording, !autoStopSent else { return }
        autoStopSent = true
        onAutoStop?()
    }

    /// Остановить запись и получить файл.
    func stop() async -> Outcome {
        guard isRecording else { return .failed }
        timer?.invalidate()
        timer = nil
        isRecording = false
        let held = startedAt.map { Date.now.timeIntervalSince($0) } ?? 0
        startedAt = nil
        let url = await capture.stopRecording()
        capture.shutdown()
        guard let url else { return held < Self.minDuration ? .tooShort : .failed }
        // Длина — по самому файлу, а не по таймеру на экране: камера могла
        // оборвать запись раньше, чем отпустили кнопку.
        let seconds = (try? await AVURLAsset(url: url).load(.duration).seconds) ?? 0
        let recorded = seconds.isFinite ? seconds : 0
        guard recorded >= Self.minDuration else {
            try? FileManager.default.removeItem(at: url)
            // Файл заметно короче, чем держали кнопку, — запись оборвалась.
            return held - recorded > 1 ? .failed : .tooShort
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
///
/// Во время записи конфигурацию сессии (входы, выходы, слои видоискателя)
/// не трогать: камера от этого обрывает файл.
final class VideoNoteCapture: NSObject, AVCaptureFileOutputRecordingDelegate, @unchecked Sendable {
    static let maxDuration: TimeInterval = 60
    private static let log = Logger(subsystem: "app.kilin", category: "video-note")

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
    /// Файл, записанный без ожидающего (запись кончилась сама).
    private var finished: URL?
    /// Сообщить, что запись кончилась сама, а не по `stopRecording`.
    private var onEnded: (@Sendable () -> Void)?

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
    /// `onEnded` — запись кончилась сама: предел длительности или обрыв.
    func startRecording(rotation: CGFloat, onEnded: @escaping @Sendable () -> Void) async -> Bool {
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
                self.onEnded = onEnded
                startWaiter = continuation
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("round-\(UUID().uuidString).mov")
                activeURL = url
                output.startRecording(to: url, recordingDelegate: self)
                queue.asyncAfter(deadline: .now() + 3) { [self] in
                    guard generation == current, let waiter = startWaiter else { return }
                    // Камера так и не начала писать — сдаёмся и убираем хвосты.
                    startWaiter = nil
                    self.onEnded = nil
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
                onEnded = nil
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
        let code = (error as NSError?)?.code
        queue.async { [self] in
            guard outputFileURL == activeURL else {
                // Запись, от которой уже отказались по таймауту.
                if let url { try? FileManager.default.removeItem(at: url) }
                return
            }
            activeURL = nil
            if let waiter = startWaiter {
                // Закончилась, так и не начавшись: файл не нужен.
                startWaiter = nil
                onEnded = nil
                if let url { try? FileManager.default.removeItem(at: url) }
                waiter.resume(returning: false)
                return
            }
            if let waiter = stopWaiter {
                stopWaiter = nil
                waiter.resume(returning: url)
            } else {
                // Кончилась сама, пока кнопку ещё держат.
                if let code { Self.log.notice("Запись кружка кончилась сама, код \(code)") }
                finished = url
                let ended = onEnded
                onEnded = nil
                ended?()
            }
        }
    }
}

/// Живой видоискатель кружка: показывает готовый слой рекордера
/// (`VideoNoteRecorder.previewLayer`). К сессии слой подключён заранее —
/// здесь он только встраивается в экран, конфигурация сессии не меняется.
struct VideoNotePreview: UIViewRepresentable {
    var previewLayer: AVCaptureVideoPreviewLayer

    func makeUIView(context: Context) -> PreviewView {
        PreviewView(previewLayer: previewLayer)
    }

    func updateUIView(_ view: PreviewView, context: Context) {}

    static func dismantleUIView(_ view: PreviewView, coordinator: ()) {
        // Слой живёт дольше экрана; новый видоискатель мог уже забрать его себе.
        if view.previewLayer.superlayer === view.layer { view.previewLayer.removeFromSuperlayer() }
    }

    final class PreviewView: UIView {
        let previewLayer: AVCaptureVideoPreviewLayer
        private var rotation: AVCaptureDevice.RotationCoordinator?

        init(previewLayer: AVCaptureVideoPreviewLayer) {
            self.previewLayer = previewLayer
            super.init(frame: .zero)
            layer.addSublayer(previewLayer)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            // Без неявной анимации слой сразу во всю рамку.
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            previewLayer.frame = bounds
            CATransaction.commit()
            // Картинка ровно при любом положении устройства.
            if rotation == nil,
               let device = previewLayer.session?.inputs
                .compactMap({ ($0 as? AVCaptureDeviceInput)?.device })
                .first(where: { $0.hasMediaType(.video) }) {
                rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
            }
            // Запись уже идёт — соединение трогаем, только если угол и правда другой.
            if let rotation, let connection = previewLayer.connection {
                let angle = rotation.videoRotationAngleForHorizonLevelPreview
                if connection.videoRotationAngle != angle, connection.isVideoRotationAngleSupported(angle) {
                    connection.videoRotationAngle = angle
                }
            }
        }
    }
}
