import SwiftUI
import CallKit
import AVFoundation
import Network
import WebRTC

/// Звонки: системный экран CallKit + аудио WebRTC + сигналинг через /api/calls.
///
/// Сервер не держит постоянных соединений: состояние звонка и ICE-кандидаты
/// забираются опросом (раз в секунду во время звонка), а поток /api/events
/// присылает событие «call», и тогда опрос идёт сразу. Закрытое приложение
/// будит VoIP-push.
///
/// Надёжность (всё само, без действий человека):
/// - связь пропала или сменилась сеть — звонящий перезапускает ICE,
///   принимающий просит его об этом через сервер (`restart`);
/// - не соединилось за 30 с или не восстановилось за 40 с — звонок
///   заканчивается с понятной причиной, а не висит «Соединение…»;
/// - запросы короткие (8 с) и повторяются при сбое сети;
/// - логины TURN берутся заранее, пока звонит.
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

    /// Сроки ожидания, в секундах.
    private enum Limits {
        /// Гудки без ответа (сервер сам заканчивает вызов через 45 с).
        static let outgoingRing: TimeInterval = 60
        /// От ответа до первого звука.
        static let connect: TimeInterval = 30
        /// Сколько ждать, что связь вернётся сама, прежде чем перезапускать.
        static let reconnectAfter: TimeInterval = 2.5
        /// Не чаще одного перезапуска за это время.
        static let recoveryInterval: TimeInterval = 6
        /// Связи нет дольше — звонок заканчивается.
        static let giveUp: TimeInterval = 40
        /// Логины TURN выдаются на сутки; держим их час.
        static let iceCache: TimeInterval = 60 * 60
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
    @ObservationIgnored private var realtimeTask: Task<Void, Never>?
    @ObservationIgnored private var statsTask: Task<Void, Never>?
    @ObservationIgnored private var watchdogTask: Task<Void, Never>?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    @ObservationIgnored private var lastPathSignature: String?
    @ObservationIgnored private var appliedAnswer = false
    @ObservationIgnored private var appliedRev = -1
    /// Номер последнего своего offer: answer к старому offer не применяем.
    @ObservationIgnored private var offerRev = 0
    @ObservationIgnored private var handledRestartSeq = 0
    @ObservationIgnored private var restarting = false
    @ObservationIgnored private var knownCallIds: [String: UUID] = [:]
    @ObservationIgnored private var lossBaseline = (lost: 0.0, received: 0.0)
    @ObservationIgnored private var ringingSince: Date?
    @ObservationIgnored private var negotiationStartedAt: Date?
    @ObservationIgnored private var disconnectedSince: Date?
    @ObservationIgnored private var lastRecoveryAt: Date?
    @ObservationIgnored private var peerState: RTCPeerConnectionState = .new
    @ObservationIgnored private var cachedIce: (config: IceServersResponse, at: Date)?
    @ObservationIgnored private var polling = false
    @ObservationIgnored private var pollAgain = false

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
        case .ringing(let incoming): incoming ? L("Входящий звонок") : L("Вызов…")
        case .connecting: L("Соединение…")
        case .active: quality == .lost ? L("Переподключение…") : (quality == .weak ? L("Слабая связь") : L("Идёт разговор"))
        case .ended(let reason): reason
        }
    }

    // MARK: Поиск входящих, пока приложение открыто

    func startWatching() {
        guard watchTask == nil else { return }
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.checkIncoming()
                // Пока жив поток событий, о входящем он скажет сам — опрос редкий.
                let live = AppModel.shared.realtime.isConnected
                try? await Task.sleep(for: .seconds(live ? 6 : 2))
            }
        }
        realtimeTask = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: .kilinRealtimeCall) {
                guard let self else { return }
                if self.current != nil {
                    Task { await self.pollNow() }
                } else {
                    await self.checkIncoming()
                }
            }
        }
    }

    func stopWatching() {
        watchTask?.cancel()
        watchTask = nil
        realtimeTask?.cancel()
        realtimeTask = nil
    }

    private func checkIncoming() async {
        guard phase == .idle, current == nil, Keychain.sessionToken != nil,
              let poll = try? await api.pollCall(chatId: nil),
              let call = poll.call, !call.isCaller, call.status == .ringing,
              knownCallIds[call.id] == nil, phase == .idle, current == nil
        else { return }
        // Не «Kilin»: так зовут ИИ-ассистента, и казалось бы, что звонит он.
        let (name, style) = nameResolver?(call.chatId) ?? (Self.unknownCaller, .empty)
        reportIncoming(chatId: call.chatId, callId: call.id, name: name, style: style, completion: nil)
    }

    /// Имя, когда собеседника нет в списке чатов и сервер его не прислал.
    private static let unknownCaller = L("Входящий звонок")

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
        // Пока звонит, запасаем логины TURN: ответ соединится быстрее.
        prefetchIce()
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
        ringingSince = Date()
        isScreenPresented = true
        updateProximity()
        startWatchdog()
        let action = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: name))
        action.isVideo = false
        controller.request(CXTransaction(action: action)) { [weak self] error in
            guard let error else { return }
            Task { @MainActor in self?.cleanup(reason: L("Не удалось начать звонок: %@", "\(error.localizedDescription)")) }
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
        updateProximity()
    }

    /// Телефон у уха — экран гаснет, щека не нажимает кнопки. С громкой
    /// связью и вне звонка датчик выключен.
    private func updateProximity() {
        UIDevice.current.isProximityMonitoringEnabled = isInCall && !speaker
    }

    // MARK: Переговоры

    /// Логины TURN (ICE-серверы): из запаса, если он свежий, иначе с сервера.
    private func iceConfig() async throws -> IceServersResponse {
        if let cachedIce, Date().timeIntervalSince(cachedIce.at) < Limits.iceCache {
            return cachedIce.config
        }
        let config = try await retrying { try await self.api.iceConfig() }
        cachedIce = (config, Date())
        return config
    }

    private func prefetchIce() {
        Task { _ = try? await iceConfig() }
    }

    /// Повтор запроса, который можно безопасно повторить, при сбое сети:
    /// на телефоне она моргает, особенно при переходе Wi-Fi ↔ LTE.
    /// Ответ сервера с ошибкой (занято, завершён) не повторяется.
    private func retrying<T>(attempts: Int = 3, _ body: () async throws -> T) async throws -> T {
        var attempt = 0
        while true {
            do {
                return try await body()
            } catch let error as APIError where error.kind == .network && attempt < attempts - 1 {
                attempt += 1
                try await Task.sleep(for: .milliseconds(500 * attempt))
            }
        }
    }

    /// Соединение WebRTC для звонка `uuid`. Звонок успели закончить, пока
    /// шли запросы, — соединение не создаётся и не достаётся следующему звонку.
    private func makeClient(for uuid: UUID) async throws -> WebRTCClient {
        guard await AVAudioApplication.requestRecordPermission() else { throw CallError.microphone }
        let config = try await iceConfig()
        guard current?.uuid == uuid else { throw CallError.cancelled }
        guard let client = WebRTCClient(iceServers: config.iceServers, relayOnly: config.relayOnly) else {
            throw CallError.negotiation
        }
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
        // Кандидат можно послать повторно: лишний собеседник просто отбросит.
        Task { [weak self] in
            _ = try? await self?.retrying { try await api.callSignal(["action": "ice", "chatId": chatId, "candidate": body]) }
        }
    }

    private func performStart(_ action: CXStartCallAction) {
        guard let current else { action.fail(); return }
        configureAudioSession()
        Task {
            do {
                let client = try await makeClient(for: current.uuid)
                let offer = try await client.makeOffer()
                let response = try await api.callSignal(
                    ["action": "start", "chatId": current.chatId, "sdp": ["type": offer.type, "sdp": offer.sdp]],
                    as: StartCallResponse.self
                )
                // Положили трубку, пока ждали сервер, — у собеседника не должно звонить.
                guard self.current?.uuid == current.uuid else {
                    try? await api.callSignal(["action": "cancel", "chatId": current.chatId])
                    return
                }
                self.current?.callId = response.call?.id
                if let id = response.call?.id { knownCallIds[id] = current.uuid }
                offerRev = 0
                action.fulfill()
                provider.reportOutgoingCall(with: current.uuid, startedConnectingAt: Date())
                client.resumeTrickle()
                startPolling()
            } catch {
                action.fail()
                if self.current?.uuid == current.uuid { cleanup(reason: error.localizedDescription) }
            }
        }
    }

    private func performAnswer(_ action: CXAnswerCallAction) {
        guard let current else { action.fail(); return }
        configureAudioSession()
        isScreenPresented = true
        phase = .connecting
        negotiationStartedAt = Date()
        updateProximity()
        startWatchdog()
        Task {
            do {
                let poll = try await retrying { try await self.api.pollCall(chatId: current.chatId) }
                guard self.current?.uuid == current.uuid else { action.fail(); return }
                guard let call = poll.call, call.status != .ended, let offer = call.offer else {
                    action.fail()
                    cleanup(reason: L("Звонок завершён"))
                    return
                }
                bufferedIce.append(contentsOf: poll.ice)
                let client = try await makeClient(for: current.uuid)
                let answer = try await client.acceptOffer(offer)
                try await sendAnswer([
                    "action": "answer", "chatId": current.chatId,
                    "sdp": ["type": answer.type, "sdp": answer.sdp], "rev": call.rev,
                ])
                appliedRev = call.rev
                self.current?.answered = true
                client.resumeTrickle()
                action.fulfill()
            } catch {
                action.fail()
                guard self.current?.uuid == current.uuid else { return }
                let signal = self.current?.answered == true ? "end" : "decline"
                try? await api.callSignal(["action": signal, "chatId": current.chatId])
                cleanup(reason: error.localizedDescription)
            }
        }
    }

    /// Ответ на offer с повтором. Если первая попытка дошла до сервера, а
    /// ответ потерялся, повтор получит «уже принят» — это успех.
    private func sendAnswer(_ body: [String: Any]) async throws {
        var lostResponse = false
        for attempt in 0..<3 {
            do {
                try await api.callSignal(body)
                return
            } catch let error as APIError where error.kind == .network && attempt < 2 {
                lostResponse = true
                try await Task.sleep(for: .milliseconds(500 * (attempt + 1)))
            } catch let error as APIError where error.status == 409 && lostResponse {
                return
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
                await self?.pollNow()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    /// Опрос сейчас. Если опрос уже идёт, после него будет ещё один:
    /// сигнал сервера мог прийти, когда ответ уже был в пути.
    private func pollNow() async {
        if polling {
            pollAgain = true
            return
        }
        polling = true
        defer { polling = false }
        repeat {
            pollAgain = false
            await pollOnce()
        } while pollAgain && current != nil
    }

    private func pollOnce() async {
        guard let current else { return }
        let poll: CallPoll
        do {
            poll = try await api.pollCall(chatId: current.chatId)
        } catch {
            return // сеть моргнула — попробуем через секунду
        }
        // Пока ждали ответ, звонок мог закончиться (экран «Звонок завершён»
        // ещё показан) — поздний ответ его не трогает.
        guard self.current?.uuid == current.uuid, isInCall else { return }

        guard let call = poll.call, current.callId == nil || call.id == current.callId else {
            remoteEnded(reason: L("Звонок завершён"), cxReason: .remoteEnded)
            return
        }

        for candidate in poll.ice {
            if let rtc { rtc.addRemote(candidate) } else { bufferedIce.append(candidate) }
        }

        if call.status == .ended {
            let reason: String
            let cxReason: CXCallEndedReason
            if call.lost {
                reason = L("Связь потеряна"); cxReason = .failed
            } else if call.unanswered == true {
                reason = current.outgoing ? L("Нет ответа") : L("Пропущенный звонок"); cxReason = .unanswered
            } else if current.outgoing && !appliedAnswer && call.endedBy == "to" {
                reason = L("Звонок отклонён"); cxReason = .remoteEnded
            } else if !current.outgoing && !current.answered {
                reason = L("Пропущенный звонок"); cxReason = .unanswered
            } else {
                reason = L("Звонок завершён"); cxReason = .remoteEnded
            }
            remoteEnded(reason: reason, cxReason: cxReason)
            return
        }

        if current.outgoing {
            // Answer только к последнему своему offer: ответ на старый
            // (до перезапуска) испортил бы соединение.
            if let answer = call.answer, !appliedAnswer, call.rev == offerRev, let rtc {
                appliedAnswer = true
                ringingSince = nil
                if phase != .active {
                    phase = .connecting
                    if negotiationStartedAt == nil { negotiationStartedAt = Date() }
                }
                do { try await rtc.applyAnswer(answer) } catch { appliedAnswer = false }
            }
            if let seq = call.restartSeq, seq > handledRestartSeq {
                // Собеседник потерял связь и просит перезапуск.
                handledRestartSeq = seq
                lastRecoveryAt = Date()
                Task { await restartIce() }
            }
        } else if current.answered, call.rev > appliedRev, let offer = call.offer, let rtc {
            // Звонящий сменил сеть и прислал новый offer (ICE restart).
            appliedRev = call.rev
            let answer = try? await rtc.acceptOffer(offer)
            if let answer {
                try? await sendAnswer([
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
        // Событие от уже закрытого соединения могло прийти после конца звонка.
        guard var current, isInCall else { return }
        peerState = state
        switch state {
        case .connected:
            quality = .good
            disconnectedSince = nil
            if phase != .active {
                phase = .active
                if current.startedAt == nil {
                    current.startedAt = Date()
                    self.current = current
                }
                if current.outgoing { provider.reportOutgoingCall(with: current.uuid, connectedAt: Date()) }
                startStats()
                startPathMonitor()
                updateProximity()
            }
        case .disconnected, .failed:
            quality = .lost
            if disconnectedSince == nil { disconnectedSince = Date() }
            // «disconnected» часто проходит само за секунду-две — ждёт
            // сторож; «failed» само не пройдёт — перезапуск сразу.
            if state == .failed { recover(force: true) }
        default:
            break
        }
    }

    /// Связь пропала: звонящий перезапускает ICE сам, принимающий просит
    /// его об этом через сервер. Не чаще раза в несколько секунд.
    private func recover(force: Bool = false) {
        guard let current, isInCall else { return }
        let interval = force ? 2 : Limits.recoveryInterval
        if let last = lastRecoveryAt, Date().timeIntervalSince(last) < interval { return }
        lastRecoveryAt = Date()
        if current.outgoing {
            Task { await restartIce() }
        } else if current.answered {
            let api = self.api
            let chatId = current.chatId
            Task { try? await api.callSignal(["action": "restart", "chatId": chatId]) }
        }
    }

    /// ICE restart и новый offer (как в веб-версии). Только звонящий и
    /// только после ответа: до него сервер перезапуск не примет.
    private func restartIce() async {
        guard let current, current.outgoing, let rtc, isInCall, !restarting,
              appliedAnswer || phase == .active
        else { return }
        restarting = true
        defer { restarting = false }
        do {
            let offer = try await rtc.makeOffer(iceRestart: true)
            let response = try await api.callSignal(
                ["action": "reoffer", "chatId": current.chatId, "sdp": ["type": offer.type, "sdp": offer.sdp]],
                as: ReofferResponse.self
            )
            guard self.current?.uuid == current.uuid else { return }
            if let rev = response.rev { offerRev = rev }
            appliedAnswer = false
            rtc.resumeTrickle()
            Task { await pollNow() }
        } catch {
            // Кандидаты не держим: следующая попытка — по сторожу или смене сети.
            rtc.resumeTrickle()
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
                // Сменилась сеть: старый путь звука почти наверняка умер.
                self.recover(force: true)
            }
        }
        monitor.start(queue: DispatchQueue(label: "kilin.path"))
        pathMonitor = monitor
    }

    /// Сторож звонка: раз в секунду проверяет, не пора ли перезапустить
    /// связь или закончить звонок, который уже не соединится.
    private func startWatchdog() {
        watchdogTask?.cancel()
        watchdogTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                self?.watchdogTick()
            }
        }
    }

    private func watchdogTick() {
        guard current != nil, isInCall else { return }
        let now = Date()
        switch phase {
        case .ringing(incoming: false):
            if let since = ringingSince, now.timeIntervalSince(since) > Limits.outgoingRing {
                fail(reason: L("Нет ответа"), signal: "cancel", cxReason: .unanswered)
            }
        case .connecting:
            guard let since = negotiationStartedAt else { return }
            let elapsed = now.timeIntervalSince(since)
            if elapsed > Limits.connect {
                fail(reason: L("Не удалось соединиться"), signal: "end", cxReason: .failed)
            } else if elapsed > 10, peerState != .connected {
                recover()
            }
        case .active:
            guard let since = disconnectedSince else { return }
            let elapsed = now.timeIntervalSince(since)
            if elapsed > Limits.giveUp {
                fail(reason: L("Связь потеряна"), signal: "end", cxReason: .failed)
            } else if elapsed > Limits.reconnectAfter {
                recover()
            }
        default:
            break
        }
    }

    /// Звонок не спасти: сообщаем собеседнику и CallKit, закрываем.
    private func fail(reason: String, signal: String, cxReason: CXCallEndedReason) {
        guard let current else { return }
        let api = self.api
        let chatId = current.chatId
        Task { try? await api.callSignal(["action": signal, "chatId": chatId]) }
        provider.reportCall(with: current.uuid, endedAt: Date(), reason: cxReason)
        cleanup(reason: reason)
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
                } else if self.disconnectedSince == nil {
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
        watchdogTask?.cancel(); watchdogTask = nil
        pathMonitor?.cancel(); pathMonitor = nil
        lastPathSignature = nil
        rtc?.close(); rtc = nil
        bufferedIce = []
        appliedAnswer = false
        appliedRev = -1
        offerRev = 0
        handledRestartSeq = 0
        restarting = false
        ringingSince = nil
        negotiationStartedAt = nil
        disconnectedSince = nil
        lastRecoveryAt = nil
        peerState = .new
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

        phase = .ended(reason ?? L("Звонок завершён"))
        updateProximity()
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
