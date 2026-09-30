import Foundation
import Speech

/// Расшифровка голосовых на iPhone (распознавание речи Apple). Если язык
/// поддерживает распознавание на устройстве — звук никуда не уходит.
enum Transcriber {
    enum TranscriptionError: LocalizedError {
        case denied, unavailable, empty

        var errorDescription: String? {
            switch self {
            case .denied: L("Разрешите распознавание речи: Настройки → Kilin")
            case .unavailable: L("Распознавание речи сейчас недоступно")
            case .empty: L("В голосовом не удалось разобрать слов")
            }
        }
    }

    static func transcribe(url: URL, locale: Locale = Localization.locale) async throws -> String {
        guard await authorize() == .authorized else { throw TranscriptionError.denied }
        guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(),
              recognizer.isAvailable
        else { throw TranscriptionError.unavailable }

        let request = SFSpeechURLRecognitionRequest(url: url)
        request.shouldReportPartialResults = false
        request.addsPunctuation = true
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        let text: String = try await withCheckedThrowingContinuation { continuation in
            let once = ResumeOnce()
            // Обработчик держит распознаватель, пока идёт распознавание.
            _ = recognizer.recognitionTask(with: request) { [recognizer] result, error in
                _ = recognizer
                if let error {
                    if once.claim() { continuation.resume(throwing: error) }
                    return
                }
                if let result, result.isFinal, once.claim() {
                    continuation.resume(returning: result.bestTranscription.formattedString)
                }
            }
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw TranscriptionError.empty }
        return trimmed
    }

    private static func authorize() async -> SFSpeechRecognizerAuthorizationStatus {
        let current = SFSpeechRecognizer.authorizationStatus()
        guard current == .notDetermined else { return current }
        return await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }
}

/// Продолжение возобновляется ровно один раз, даже если распознавание
/// пришлёт и результат, и ошибку.
private final class ResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}
