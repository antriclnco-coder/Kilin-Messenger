import SwiftUI

// Части чата с Kilin: живой пузырь ответа, ошибка, приветствие и согласие.

/// Ответ Kilin, пока он печатается: входящий пузырь с текстом из потока.
/// Готовое сообщение приходит в ленту и сменяет его.
struct AssistantLiveRow: View {
    var phase: AssistantStream.Phase
    var text: String
    var theme: ChatTheme

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shape: UnevenRoundedRectangle {
        MessageRow.bubbleShape(own: false, first: true, last: true, radius: theme.bubbleRadius)
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: 6) {
            VStack(alignment: .leading, spacing: 6) {
                if !text.isEmpty {
                    MarkdownText(text: text, foreground: theme.incomingText, linkTint: theme.onBubble(own: false))
                }
                if phase != .idle {
                    HStack(spacing: 6) {
                        TypingDots()
                        if text.isEmpty {
                            Text(phase == .thinking ? "Kilin думает…" : "Kilin печатает…")
                                .font(.subheadline)
                        }
                    }
                    .foregroundStyle(theme.incomingText.opacity(0.6))
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(shape.fill(theme.incomingFill))
            .contentShape(shape)
            .frame(maxWidth: 640, alignment: .leading)
            .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: text.isEmpty)

            Spacer(minLength: 16)
        }
        .padding(.top, 8)
        .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .bottomLeading)))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(text.isEmpty ? "Kilin отвечает" : "Kilin отвечает: \(text)")
    }
}

/// Kilin не смог ответить: причина и «Повторить».
struct AssistantFailureRow: View {
    var message: String
    var onRetry: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("Повторить", action: onRetry)
                .font(.footnote.weight(.semibold))
                .buttonStyle(.plain)
                .foregroundStyle(.tint)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: .rect(cornerRadius: 16))
        .padding(.top, 8)
        .transition(.opacity)
        .accessibilityElement(children: .combine)
    }
}

/// Пустой чат с Kilin: кто это и с чего начать.
struct AssistantEmptyState: View {
    var enabled: Bool
    var onPick: (String) -> Void

    struct Suggestion: Hashable {
        var icon: String
        var text: String
    }

    static let suggestions: [Suggestion] = [
        Suggestion(icon: "sparkles", text: "Что ты умеешь?"),
        Suggestion(icon: "text.bubble", text: "Помоги вежливо ответить на сообщение"),
        Suggestion(icon: "lightbulb", text: "Объясни простыми словами, как работает ИИ"),
        Suggestion(icon: "list.bullet.clipboard", text: "Составь план дел на неделю"),
        Suggestion(icon: "questionmark.circle", text: "Как создать папку с чатами в Kilin?"),
    ]

    var body: some View {
        VStack(spacing: 14) {
            KilinAvatarFace(size: 76)
                .padding(.bottom, 4)
            HStack(spacing: 5) {
                Text("Kilin").font(.title2.weight(.bold))
                VerifiedBadge()
            }
            Text("ИИ-ассистент прямо в мессенджере. Спросите что угодно, пришлите фото или голосовое — отвечу здесь.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 24)

            VStack(spacing: 8) {
                ForEach(Self.suggestions, id: \.text) { suggestion in
                    Button {
                        onPick(suggestion.text)
                    } label: {
                        Label(suggestion.text, systemImage: suggestion.icon)
                            .font(.subheadline)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .background(.regularMaterial, in: .rect(cornerRadius: 14))
                            .contentShape(.rect(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .disabled(!enabled)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 6)
        }
        .frame(maxWidth: 460)
        .frame(maxWidth: .infinity)
    }
}

/// Согласие перед первым сообщением Kilin (App Store 5.1.2(i): передача данных
/// стороннему ИИ — только с явного разрешения). Хранится на устройстве.
enum AssistantConsent {
    private static let key = "kilin.assistant.consent"

    static var isGiven: Bool {
        get { UserDefaults.standard.bool(forKey: key) }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }
}

/// Карточка вместо поля ввода, пока согласия нет.
struct AssistantConsentCard: View {
    var onAccept: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "sparkles")
                    .font(.title2)
                    .foregroundStyle(.tint)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Kilin — нейросеть")
                        .font(.subheadline.weight(.semibold))
                    Text("Чтобы ответить, Kilin отправляет сообщения, фото и расшифровки голосовых из этого чата на обработку сервису искусственного интеллекта. Другие ваши чаты он не видит. Не пишите сюда пароли, коды из СМС и данные карт.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Нейросеть может ошибаться — проверяйте важное.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            Button(action: onAccept) {
                Text("Понятно, начать")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 40)
            }
            .buttonStyle(.glassProminent)
        }
        .padding(14)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
}
