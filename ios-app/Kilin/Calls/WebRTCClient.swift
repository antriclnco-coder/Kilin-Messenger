import Foundation
import WebRTC

/// Аудиосоединение WebRTC. Протокол как у веб-клиента Kilin:
/// описание (SDP) уходит целиком с уже собранными кандидатами, а кандидаты,
/// найденные позже, досылаются по одному (trickle) после `resumeTrickle()`.
final class WebRTCClient: NSObject, RTCPeerConnectionDelegate, @unchecked Sendable {
    struct Stats {
        var rtt: Double?
        var lost: Double
        var received: Double
    }

    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory()
    }()

    /// Сбор кандидатов перед отправкой описания: до 1,5 с или 300 мс после relay.
    private static let gatherLimit: TimeInterval = 1.5

    private let peer: RTCPeerConnection
    private let audioTrack: RTCAudioTrack
    private let queue = DispatchQueue(label: "kilin.webrtc")

    private var trickle = false
    private var held: [RTCIceCandidate] = []
    private var pendingRemote: [RTCIceCandidate] = []
    private var gatherWaiters: [CheckedContinuation<Void, Never>] = []
    private var sawRelay = false

    /// Новый локальный кандидат для отправки собеседнику (вызывается не на главном потоке).
    var onCandidate: ((IceCandidateDTO) -> Void)?
    var onConnectionChange: ((RTCPeerConnectionState) -> Void)?

    /// `relayOnly` — только через TURN сервера Kilin (без прямого соединения).
    init?(iceServers: [IceServerDTO], relayOnly: Bool = false) {
        let configuration = RTCConfiguration()
        configuration.iceServers = iceServers.map {
            RTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential)
        }
        configuration.iceTransportPolicy = relayOnly ? .relay : .all
        configuration.sdpSemantics = .unifiedPlan
        configuration.bundlePolicy = .maxBundle
        configuration.rtcpMuxPolicy = .require
        // TCP-кандидаты — запасной путь там, где UDP режут (TURN по TCP 3478).
        configuration.tcpCandidatePolicy = .enabled
        // Непрерывный сбор: при смене сети (Wi-Fi ↔ LTE) новые кандидаты
        // появляются сами и досылаются собеседнику.
        configuration.continualGatheringPolicy = .gatherContinually

        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let peer = Self.factory.peerConnection(with: configuration, constraints: constraints, delegate: nil) else {
            return nil
        }
        self.peer = peer

        let audioConstraints = RTCMediaConstraints(
            mandatoryConstraints: nil,
            optionalConstraints: ["googEchoCancellation": "true", "googNoiseSuppression": "true"]
        )
        let source = Self.factory.audioSource(with: audioConstraints)
        audioTrack = Self.factory.audioTrack(with: source, trackId: "kilin-audio")
        super.init()
        peer.delegate = self
        peer.add(audioTrack, streamIds: ["kilin-stream"])
    }

    var isMuted: Bool {
        get { !audioTrack.isEnabled }
        set { audioTrack.isEnabled = !newValue }
    }

    func close() {
        peer.delegate = nil
        peer.close()
        queue.sync {
            let waiters = gatherWaiters
            gatherWaiters = []
            waiters.forEach { $0.resume() }
        }
    }

    // MARK: Переговоры

    func makeOffer(iceRestart: Bool = false) async throws -> SessionDescription {
        queue.sync { trickle = false; sawRelay = false }
        var mandatory = ["OfferToReceiveAudio": "true"]
        if iceRestart { mandatory["IceRestart"] = "true" }
        let constraints = RTCMediaConstraints(mandatoryConstraints: mandatory, optionalConstraints: nil)
        let offer = try await createDescription { self.peer.offer(for: constraints, completionHandler: $0) }
        try await setLocal(offer)
        return await snapshot()
    }

    func acceptOffer(_ offer: SessionDescription) async throws -> SessionDescription {
        queue.sync { trickle = false; sawRelay = false }
        try await setRemote(RTCSessionDescription(type: .offer, sdp: offer.sdp))
        await flushPendingRemote()
        let constraints = RTCMediaConstraints(mandatoryConstraints: ["OfferToReceiveAudio": "true"], optionalConstraints: nil)
        let answer = try await createDescription { self.peer.answer(for: constraints, completionHandler: $0) }
        try await setLocal(answer)
        return await snapshot()
    }

    func applyAnswer(_ answer: SessionDescription) async throws {
        try await setRemote(RTCSessionDescription(type: .answer, sdp: answer.sdp))
        await flushPendingRemote()
    }

    /// Описание дошло до сервера — досылаем кандидатов, найденных после него.
    func resumeTrickle() {
        let toSend: [RTCIceCandidate] = queue.sync {
            trickle = true
            let list = held
            held = []
            return list
        }
        toSend.forEach { onCandidate?(Self.dto($0)) }
    }

    func addRemote(_ candidate: IceCandidateDTO) {
        let ice = RTCIceCandidate(sdp: candidate.candidate, sdpMLineIndex: candidate.sdpMLineIndex ?? 0, sdpMid: candidate.sdpMid)
        if peer.remoteDescription == nil {
            queue.sync { pendingRemote.append(ice) }
            return
        }
        peer.add(ice) { _ in }
    }

    func stats() async -> Stats {
        await withCheckedContinuation { continuation in
            peer.statistics { report in
                var result = Stats(rtt: nil, lost: 0, received: 0)
                for stat in report.statistics.values {
                    let values = stat.values
                    if stat.type == "candidate-pair",
                       (values["state"] as? String) == "succeeded",
                       (values["nominated"] as? NSNumber)?.boolValue == true,
                       let rtt = values["currentRoundTripTime"] as? NSNumber {
                        result.rtt = rtt.doubleValue
                    }
                    if stat.type == "inbound-rtp", (values["kind"] as? String) == "audio" {
                        result.lost += (values["packetsLost"] as? NSNumber)?.doubleValue ?? 0
                        result.received += (values["packetsReceived"] as? NSNumber)?.doubleValue ?? 0
                    }
                }
                continuation.resume(returning: result)
            }
        }
    }

    // MARK: Внутреннее

    private func createDescription(
        _ body: @escaping (@escaping (RTCSessionDescription?, Error?) -> Void) -> Void
    ) async throws -> RTCSessionDescription {
        try await withCheckedThrowingContinuation { continuation in
            body { description, error in
                if let description {
                    continuation.resume(returning: description)
                } else {
                    continuation.resume(throwing: error ?? CallError.negotiation)
                }
            }
        }
    }

    private func setLocal(_ description: RTCSessionDescription) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            peer.setLocalDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    private func setRemote(_ description: RTCSessionDescription) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            peer.setRemoteDescription(description) { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    private func flushPendingRemote() async {
        let list: [RTCIceCandidate] = queue.sync {
            let list = pendingRemote
            pendingRemote = []
            return list
        }
        for candidate in list { peer.add(candidate) { _ in } }
    }

    /// Ждём сбора кандидатов и отдаём локальное описание уже с ними.
    private func snapshot() async -> SessionDescription {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let done: Bool = queue.sync {
                if peer.iceGatheringState == .complete { return true }
                gatherWaiters.append(continuation)
                return false
            }
            if done {
                continuation.resume()
                return
            }
            queue.asyncAfter(deadline: .now() + Self.gatherLimit) { [weak self] in
                self?.finishGathering()
            }
        }
        let local = peer.localDescription
        queue.sync { held = [] }
        return SessionDescription(
            type: local.map { RTCSessionDescription.string(for: $0.type) } ?? "offer",
            sdp: local?.sdp ?? ""
        )
    }

    private func finishGathering() {
        let waiters = gatherWaiters
        gatherWaiters = []
        waiters.forEach { $0.resume() }
    }

    private static func dto(_ candidate: RTCIceCandidate) -> IceCandidateDTO {
        IceCandidateDTO(candidate: candidate.sdp, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex)
    }

    // MARK: RTCPeerConnectionDelegate (вызывается на потоке WebRTC)

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {
        guard newState == .complete else { return }
        queue.async { [weak self] in self?.finishGathering() }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        queue.async { [weak self] in
            guard let self else { return }
            if self.trickle {
                self.onCandidate?(Self.dto(candidate))
            } else {
                self.held.append(candidate)
                // Первый relay-кандидат: TURN ответил, ждать дольше незачем.
                if candidate.sdp.contains(" typ relay"), !self.sawRelay {
                    self.sawRelay = true
                    self.queue.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.finishGathering() }
                }
            }
        }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        onConnectionChange?(newState)
    }
}

enum CallError: LocalizedError {
    case negotiation, microphone, cancelled, busy(String)

    var errorDescription: String? {
        switch self {
        case .negotiation: L("Не удалось установить соединение")
        case .microphone: L("Нет доступа к микрофону")
        case .cancelled: L("Звонок завершён")
        case .busy(let reason): reason
        }
    }
}
