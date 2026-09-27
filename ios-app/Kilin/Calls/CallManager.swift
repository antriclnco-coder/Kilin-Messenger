import SwiftUI
import CallKit
import AVFoundation
import Network
import WebRTC

/// Звонки: системный экран CallKit + аудио WebRTC + сигналинг через /api/calls.
///
/// Сервер не держит постоянных соединений: состояние звонка и ICE-кандидаты
/// забираются опросом (раз в секунду во время звонка, раз в 2 с — поиск
/// входящего, пока приложение открыто). Закрытое приложение будит VoIP-push.
@MainActor
@Observable
final class CallManager: NSObject {
    enum Phase: Equatable {
        case idle
        case ringing(incoming: Bool)
        case connecting
        case active
        case ended(String)
    }

    enum Quality { case good, weak, lost }

    struct Current: Equatable {
        var uuid: UUID
        var chatId: String
        var name: String
        var style: AvatarStyle
        var outgoing: Bool
        var callId: String?
        var startedAt: Date?
        var answered = false
    }

    private(set) var phase: Phase = .idle
    private(set) var current: Current?
    private(set) var muted = false
    private(set) var speaker = false
    private(set) var quality: Quality = .good
    var isScreenPresented = false
    var lastError: String?

    let history = CallHistoryStore()
    /// Имя и аватар собеседника по id чата (из списка чатов).
    @ObservationIgnored var nameResolver: ((String) -> (String, AvatarStyle)?)?

    private let api: APIClient
    private let provider: CXProvider
    private let controller = CXCallController()
    private var rtc: WebRTCClient?
    private var bufferedIce: [IceCandidateDTO] = []
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var watchTask: Task<Void, Never>?
    @ObservationIgnored private var statsTask: Task<Void, Never>?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    private var lastPathSignature: String?
    private var appliedAnswer = false
    private var appliedRev = -1
    private var knownCallIds: [String: UUID] = [:]
    private var lossBaseline = (lost: 0.0, received: 0.0)

    init(api: APIClient) {
        self.api = api
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = true
        configuration.iconTemplateImageData = UIImage(systemName: "bubble.left.and.bubble.right.fill")?.pngData()
        provider = CXProvider(configuration: configuration)
        super.init()
        provider.setDelegate(self, queue: nil)

        // Звуком управляет CallKit: WebRTC включает аудио только после didActivate.
        RTCAudioSession.sharedInstance().useManualAudio = true
        RTCAudioSession.sharedInstance().isAudioEnabled = false
    }

    var isInCall: Bool {
        switch phase {
        case .idle, .ended: false
        default: true
        }
    }

    var statusText: String {
        switch phase {
        case .idle: ""
        case .ringing(let incoming): incoming ? "Входящий звонок" : "Вызов…"
        case .connecting: "Соединение…"
        case .active: quality == .lost ? "Связь потеряна…" : (quality == .weak ? "Слабая связь" : "Идёт разговор")
        case .ended(let reason): reason
        }
    }

    // MARK: Поиск входящих, пока приложение открыто

    func startWatching() {
        guard watchTask == nil else { return }
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.checkIncoming()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    func stopWatching() {
        watchTask?.cancel()
        watchTask = nil
    }

    private func checkIncoming() async {
        guard phase == .idle, Keychain.sessionToken != nil,
              let poll = try? await api.pollCall(chatId: nil),
              let call = poll.call, !call.isCaller, call.status == .ringing,
              knownCallIds[call.id] == nil, phase == .idle
        else { return }
        // Не «Kilin»: так зовут ИИ-ассистента, и казалось бы, что звонит он.
        let (name, style) = nameResolver?(call.chatId) ?? (Self.unknownCaller, .empty)
        reportIncoming(chatId: call.chatId, callId: call.id, name: name, style: style, completion: nil)
    }

    /// Имя, когда собеседника нет в списке чатов и сервер его не прислал.
    private static let unknownCaller = "Входящий звонок"

    // MARK: Входящий по VoIP-push

    /// iOS требует на каждый VoIP-push сразу показать звонок через CallKit.
    func handleVoIPPush(_ payload: [AnyHashable: Any], completion: @escaping () -> Void) {
        let chatId = payload["chatId"] as? String ?? ""
        let callId = payload["callId"] as? String ?? UUID().uuidString
        let caller = (payload["caller"] as? String) ?? Self.unknownCaller
        let resolved = nameResolver?(chatId)
        let name = resolved?.0 ?? caller.replacingOccurrences(of: "@", with: "")

        if let known = knownCallIds[callId] {
            // Уже показан опросом — повторный отчёт с тем же UUID ничего не меняет.
            provider.reportNewIncomingCall(with: known, update: callUpdate(name: name)) { _ in completion() }
            return
        }
        if isInCall || chatId.isEmpty {
            // Занято: показать и сразу завершить — так требует PushKit.
            let uuid = UUID()
            provider.reportNewIncomingCall(with: uuid, update: callUpdate(name: name)) { [weak self] _ in
                self?.provider.reportCall(with: uuid, endedAt: nil, reason: .unanswered)
                completion()
            }
            return
        }
        reportIncoming(chatId: chatId, callId: callId, name: name, style: resolved?.1 ?? .empty, completion: completion)
    }

    private func callUpdate(name: String) -> CXCallUpdate {
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        return update
    }

    private func reportIncoming(chatId: String, callId: String, name: String, style: AvatarStyle, completion: (() -> Void)?) {
        let uuid = UUID()
        knownCallIds[callId] = uuid
        current = Current(uuid: uuid, chatId: chatId, name: name, style: style, outgoing: false, callId: callId)
        phase = .ringing(incoming: true)
        provider.reportNewIncomingCall(with: uuid, update: callUpdate(name: name)) { [weak self] error in
            Task { @MainActor in
                if error != nil { self?.cleanup(reason: nil) }
                completion?()
            }
        }
        startPolling()
    }

    // MARK: Исходящий

    func startCall(chatId: String, name: String, style: AvatarStyle) {
        guard !isInCall else {
            isScreenPresented = true
            return
        }
        let uuid = UUID()
        current = Current(uuid: uuid, chatId: chatId, name: name, style: style, outgoing: true)
        phase = .ringing(incoming: false)
        isScreenPresented = true
        let action = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: name))
        action.isVideo = false
        controller.request(CXTransaction(action: action)) { [weak self] error in
            guard let error else { return }
            Task { @MainActor in self?.cleanup(reason: "Не удалось начать звонок: \(error.localizedDescription)") }
        }
    }

    // MARK: Кнопки экрана звонка

    func hangUp() {
        guard let uuid = current?.uuid else { return }
        controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { [weak self] error in
            // CallKit уже не знает звонок — закрываем сами.
            if error != nil { Task { @MainActor in self?.endLocally() } }
        }
    }

    func answer() {
        guard let uuid = current?.uuid else { return }
        controller.request(CXTransaction(action: CXAnswerCallAction(call: uuid))) { _ in }
    }

    func toggleMute() {
        guard let uuid = current?.uuid else { return }
        controller.request(CXTransaction(action: CXSetMutedCallAction(call: uuid, muted: !muted))) { _ in }
    }

    func toggleSpeaker() {
        speaker.toggle()
        let session = RTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        try? session.overrideOutputAudioPort(speaker ? .speaker : .none)
        session.unlockForConfiguration()
    }

    // MARK: Переговоры

    private func makeClient() async throws -> WebRTCClient {
        guard await AVAudioApplication.requestRecordPermission() else { throw CallError.microphone }
        let servers = try await api.iceServers()
        guard let client = WebRTCClient(iceServers: servers) else { throw CallError.negotiation }
        client.onCandidate = { [weak self] candidate in
            Task { @MainActor in self?.sendCandidate(candidate) }
        }
        client.onConnectionChange = { [weak self] state in
            Task { @MainActor in self?.connectionChanged(state) }
        }
        rtc = client
        for candidate in bufferedIce { client.addRemote(candidate) }
        bufferedIce = []
        return client
    }

    private func sendCandidate(_ candidate: IceCandidateDTO) {
        guard let chatId = current?.chatId else { return }
        var body: [String: Any] = ["candidate": candidate.candidate]
        if let mid = candidate.sdpMid { body["sdpMid"] = mid }
        if let index = candidate.sdpMLineIndex { body["sdpMLineIndex"] = Int(index) }
        let api = self.api
        Task { try? await api.callSignal(["action": "ice", "chatId": chatId, "candidate": body]) }
    }

    private func performStart(_ action: CXStartCallAction) {
        guard let current else { action.fail(); return }
        configureAudioSession()
        Task {
            do {
                let client = try await makeClient()
                let offer = try await client.makeOffer()
                let response = try await api.callSignal(
                    ["action": "start", "chatId": current.chatId, "sdp": ["type": offer.type, "sdp": offer.sdp]],
                    as: StartCallResponse.self
                )
                self.current?.callId = response.call?.id
                if let id = response.call?.id { knownCallIds[id] = current.uuid }
                action.fulfill()
                provider.reportOutgoingCall(with: current.uuid, startedConnectingAt: Date())
                client.resumeTrickle()
                startPolling()
            } catch {
                action.fail()
                cleanup(reason: error.localizedDescription)
            }
        }
    }

    private func performAnswer(_ action: CXAnswerCallAction) {
        guard let current else { action.fail(); return }
        configureAudioSession()
        isScreenPresented = true
        phase = .connecting
        Task {
            do {
                let poll = try await api.pollCall(chatId: current.chatId)
                guard let call = poll.call, call.status != .ended, let offer = call.offer else {
                    action.fail()
                    cleanup(reason: "Звонок завершён")
                    return
                }
                bufferedIce.append(contentsOf: poll.ice)
                let client = try await makeClient()
                let answer = try await client.acceptOffer(offer)
                try await api.callSignal([
                    "action": "answer", "chatId": current.chatId,
                    "sdp": ["type": answer.type, "sdp": answer.sdp], "rev": call.rev,
                ])
                appliedRev = call.rev
                self.current?.answered = true
                client.resumeTrickle()
                action.fulfill()
            } catch {
                action.fail()
                try? await api.callSignal(["action": "decline", "chatId": current.chatId])
                cleanup(reason: error.localizedDescription)
            }
        }
    }

    private func performEnd(_ action: CXEndCallAction) {
        if let current {
            let signal: String
            if current.outgoing {
                signal = appliedAnswer || phase == .active ? "end" : "cancel"
            } else {
                signal = current.answered ? "end" : "decline"
            }
            let api = self.api
            let chatId = current.chatId
            Task { try? await api.callSignal(["action": signal, "chatId": chatId]) }
        }
        action.fulfill()
        cleanup(reason: nil)
    }

    // MARK: Опрос состояния звонка

    private func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.pollOnce()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func pollOnce() async {
        guard let current else { return }
        let poll: CallPoll
        do {
            poll = try await api.pollCall(chatId: current.chatId)
        } catch {
            return // сеть моргнула — попробуем через секунду
        }
        guard self.current?.uuid == current.uuid else { return }

        guard let call = poll.call, current.callId == nil || call.id == current.callId else {
            remoteEnded(reason: "Звонок завершён", cxReason: .remoteEnded)
            return
        }

        for candidate in poll.ice {
            if let rtc { rtc.addRemote(candidate) } else { bufferedIce.append(candidate) }
        }

        if call.status == .ended {
            let reason: String
            let cxReason: CXCallEndedReason
            if call.lost {
                reason = "Связь потеряна"; cxReason = .failed
            } else if current.outgoing && !appliedAnswer && call.endedBy == "to" {
                reason = "Звонок отклонён"; cxReason = .remoteEnded
            } else if !current.outgoing && !current.answered {
                reason = "Пропущенный звонок"; cxReason = .unanswered
            } else {
                reason = "Звонок завершён"; cxReason = .remoteEnded
            }
            remoteEnded(reason: reason, cxReason: cxReason)
            return
        }

        if current.outgoing {
            if let answer = call.answer, !appliedAnswer, let rtc {
                appliedAnswer = true
                if phase != .active { phase = .connecting }
                do { try await rtc.applyAnswer(answer) } catch { appliedAnswer = false }
            }
        } else if current.answered, call.rev > appliedRev, let offer = call.offer, let rtc {
            // Звонящий сменил сеть и прислал новый offer (ICE restart).
            appliedRev = call.rev
            if let answer = try? await rtc.acceptOffer(offer) {
                try? await api.callSignal([
                    "action": "answer", "chatId": current.chatId,
                    "sdp": ["type": answer.type, "sdp": answer.sdp], "rev": call.rev,
                ])
                rtc.resumeTrickle()
            }
        }
    }

    private func remoteEnded(reason: String, cxReason: CXCallEndedReason) {
        guard let uuid = current?.uuid else { return }
        provider.reportCall(with: uuid, endedAt: Date(), reason: cxReason)
        cleanup(reason: reason)
    }

    // MARK: Соединение

    private func connectionChanged(_ state: RTCPeerConnectionState) {
        guard var current else { return }
        switch state {
        case .connected:
            quality = .good
            if phase != .active {
                phase = .active
                if current.startedAt == nil {
                    current.startedAt = Date()
                    self.current = current
                }
                if current.outgoing { provider.reportOutgoingCall(with: current.uuid, connectedAt: Date()) }
                startStats()
                startPathMonitor()
            }
        case .disconnected:
            quality = .lost
        case .failed:
            quality = .lost
            if current.outgoing { Task { await restartIce() } }
        default:
            break
        }
    }

    /// Смена сети у звонящего: ICE restart и новый offer (как в веб-версии).
    private func restartIce() async {
        guard let current, current.outgoing, let rtc, isInCall else { return }
        do {
            let offer = try await rtc.makeOffer(iceRestart: true)
            _ = try await api.callSignal(
                ["action": "reoffer", "chatId": current.chatId, "sdp": ["type": offer.type, "sdp": offer.sdp]],
                as: ReofferResponse.self
            )
            appliedAnswer = false
            rtc.resumeTrickle()
        } catch {
            // Следующая попытка — при следующей смене сети или состояния.
        }
    }

    private func startPathMonitor() {
        pathMonitor?.cancel()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let signature = path.availableInterfaces.map(\.name).joined(separator: ",") + "|\(path.status == .satisfied)"
            Task { @MainActor in
                guard let self else { return }
                defer { self.lastPathSignature = signature }
                guard let previous = self.lastPathSignature, previous != signature, path.status == .satisfied else { return }
                await self.restartIce()
            }
        }
        monitor.start(queue: DispatchQueue(label: "kilin.path"))
        pathMonitor = monitor
    }

    private func startStats() {
        statsTask?.cancel()
        lossBaseline = (0, 0)
        statsTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard let self, let rtc = self.rtc else { return }
                let stats = await rtc.stats()
                let lost = stats.lost - self.lossBaseline.lost
                let received = stats.received - self.lossBaseline.received
                self.lossBaseline = (stats.lost, stats.received)
                let lossRate = lost + received > 0 ? lost / (lost + received) : 1
                if received == 0 {
                    self.quality = .lost
                } else if lossRate > 0.08 || (stats.rtt ?? 0) > 0.6 {
                    self.quality = .weak
                } else {
                    self.quality = .good
                }
            }
        }
    }

    private func configureAudioSession() {
        let session = RTCAudioSession.sharedInstance()
        session.lockForConfiguration()
        try? session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
        session.unlockForConfiguration()
    }

    // MARK: Завершение

    private func endLocally() {
        if let current {
            let api = self.api
            let chatId = current.chatId
            Task { try? await api.callSignal(["action": "end", "chatId": chatId]) }
        }
        cleanup(reason: nil)
    }

    private func cleanup(reason: String?) {
        guard let finished = current else {
            phase = .idle
            return
        }
        pollTask?.cancel(); pollTask = nil
        statsTask?.cancel(); statsTask = nil
        pathMonitor?.cancel(); pathMonitor = nil
        lastPathSignature = nil
        rtc?.close(); rtc = nil
        bufferedIce = []
        appliedAnswer = false
        appliedRev = -1
        muted = false
        if speaker { toggleSpeaker() }

        let duration = finished.startedAt.map { Date().timeIntervalSince($0) } ?? 0
        history.add(CallRecord(
            chatId: finished.chatId,
            name: finished.name,
            style: finished.style,
            outgoing: finished.outgoing,
            missed: !finished.outgoing && !finished.answered,
            date: Date(),
            duration: duration
        ))

        phase = .ended(reason ?? "Звонок завершён")
        let uuid = finished.uuid
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard let self, self.current?.uuid == uuid else { return }
            self.current = nil
            self.phase = .idle
            self.isScreenPresented = false
            self.quality = .good
        }
    }
}

// MARK: - CXProviderDelegate (очередь nil = главный поток)

extension CallManager: CXProviderDelegate {
    nonisolated func providerDidReset(_ provider: CXProvider) {
        MainActor.assumeIsolated { self.cleanup(reason: nil) }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        MainActor.assumeIsolated { self.performStart(action) }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        MainActor.assumeIsolated { self.performAnswer(action) }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        MainActor.assumeIsolated { self.performEnd(action) }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        MainActor.assumeIsolated {
            self.muted = action.isMuted
            self.rtc?.isMuted = action.isMuted
            action.fulfill()
        }
    }

    nonisolated func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        RTCAudioSession.sharedInstance().audioSessionDidActivate(audioSession)
        RTCAudioSession.sharedInstance().isAudioEnabled = true
    }

    nonisolated func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        RTCAudioSession.sharedInstance().isAudioEnabled = false
        RTCAudioSession.sharedInstance().audioSessionDidDeactivate(audioSession)
    }
}

// MARK: - История звонков (на устройстве)

struct CallRecord: Codable, Identifiable, Hashable {
    var id = UUID()
    var chatId: String
    var name: String
    var style: AvatarStyle
    var outgoing: Bool
    var missed: Bool
    var date: Date
    var duration: TimeInterval
}

@MainActor
@Observable
final class CallHistoryStore {
    private(set) var records: [CallRecord] = []

    init() {
        records = LocalCache.load([CallRecord].self, from: "calls") ?? []
    }

    func add(_ record: CallRecord) {
        records.insert(record, at: 0)
        if records.count > 200 { records.removeLast(records.count - 200) }
        LocalCache.save(records, as: "calls")
    }

    func remove(_ record: CallRecord) {
        records.removeAll { $0.id == record.id }
        LocalCache.save(records, as: "calls")
    }

    func clear() {
        records = []
        LocalCache.save(records, as: "calls")
    }
}
