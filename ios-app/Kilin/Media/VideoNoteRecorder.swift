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

    private(set) var isRecording = false
    private(set) var duration: TimeInterval = 0

    /// Сессия захвата: видоискатель кружка (`VideoNotePreview`) показывает её.
    @ObservationIgnored let capture = VideoNoteCapture()
    /// Упёрлись в предел длительности — экран отправляет кружок сам.
    @ObservationIgnored var onLimit: (() -> Void)?
    @ObservationIgnored private var starting = false
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var startedAt: Date?

    /// Спросить доступ, включить камеру и начать запись. false — нет
    /// доступа к камере или микрофону либо камеры нет вовсе.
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
        capture.startRecording(rotation: rotation)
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

    /// Остановить и вернуть файл (nil — слишком короткое или не записалось).
    func stop() async -> URL? {
        guard isRecording else { return nil }
        timer?.invalidate()
        timer = nil
        isRecording = false
        let recorded = startedAt.map { Date.now.timeIntervalSince($0) } ?? 0
        startedAt = nil
        let url = await capture.stopRecording()
        capture.shutdown()
        guard let url else { return nil }
        guard recorded >= 1 else {
            try? FileManager.default.removeItem(at: url)
            return nil
        }
        return url
    }

    func cancel() {
        guard isRecording else { return }
        Task {
            if let url = await stop() { try? FileManager.default.removeItem(at: url) }
        }
    }
}

/// Сессия захвата кружка на своей очереди: startRunning/stopRunning блокируют поток.
final class VideoNoteCapture: NSObject, AVCaptureFileOutputRecordingDelegate, @unchecked Sendable {
    static let maxDuration: TimeInterval = 60

    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "kilin.video-note")
    private let output = AVCaptureMovieFileOutput()
    private var device: AVCaptureDevice?
    private var configured = false
    private var recording = false
    /// Ждёт файл после stopRecording.
    private var waiter: CheckedContinuation<URL?, Never>?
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

    func startRecording(rotation: CGFloat) {
        queue.async { [self] in
            guard session.isRunning, !recording else { return }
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
            finished = nil
            recording = true
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("round-\(UUID().uuidString).mov")
            output.startRecording(to: url, recordingDelegate: self)
        }
    }

    func stopRecording() async -> URL? {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                if recording {
                    waiter = continuation
                    output.stopRecording()
                } else {
                    continuation.resume(returning: finished)
                    finished = nil
                }
            }
        }
    }

    func shutdown() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
        }
    }

    func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo outputFileURL: URL, from connections: [AVCaptureConnection], error: Error?) {
        // Предел длительности — тоже «ошибка», но файл при этом цел.
        let intact = error == nil
            || (error as NSError?)?.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool == true
        if !intact { try? FileManager.default.removeItem(at: outputFileURL) }
        let url = intact ? outputFileURL : nil
        queue.async { [self] in
            recording = false
            if let waiter {
                self.waiter = nil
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
