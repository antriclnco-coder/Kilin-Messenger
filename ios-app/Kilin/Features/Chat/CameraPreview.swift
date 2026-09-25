import AVFoundation
import SwiftUI

/// Живой видоискатель на плитке «Камера» в листе вложений.
/// Сам доступ к камере не спрашивает: превью включаем, только если
/// разрешение уже дано (`isAuthorized`), иначе плитка — просто иконка.
struct CameraPreview: UIViewRepresentable {
    var isRunning: Bool

    static var isAuthorized: Bool {
        AVCaptureDevice.authorizationStatus(for: .video) == .authorized
    }

    func makeCoordinator() -> CameraPreviewSession { CameraPreviewSession() }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer.session = context.coordinator.session
        view.previewLayer.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {
        if isRunning { context.coordinator.start() } else { context.coordinator.stop() }
    }

    static func dismantleUIView(_ view: PreviewView, coordinator: CameraPreviewSession) {
        coordinator.stop()
    }

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }
}

/// Сессия захвата на своей очереди: startRunning/stopRunning блокируют поток.
final class CameraPreviewSession: @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "kilin.camera-preview")
    private var configured = false

    func start() {
        queue.async { [self] in
            if !configured { configure() }
            if configured, !session.isRunning { session.startRunning() }
        }
    }

    func stop() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
        }
    }

    private func configure() {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: device)
        else { return }
        session.beginConfiguration()
        session.sessionPreset = .medium
        if session.canAddInput(input) { session.addInput(input) }
        session.commitConfiguration()
        configured = true
    }
}
