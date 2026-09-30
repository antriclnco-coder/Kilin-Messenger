import SwiftUI

/// Кнопки под сообщением бота: строки одинаковых по ширине кнопок, как
/// inline-клавиатура в Telegram. Ссылки помечены стрелкой. Ширину даёт колонка
/// сообщения (`BubbleColumn`): клавиатура не шире пузыря, к которому относится.
struct BotButtons: View {
    var rows: [[MessageButton]]
    var tint: Color
    var onPress: (MessageButton) -> Void

    var body: some View {
        VStack(spacing: 4) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: 4) {
                    ForEach(Array(row.enumerated()), id: \.offset) { _, button in
                        Button {
                            onPress(button)
                        } label: {
                            HStack(spacing: 4) {
                                Text(button.text)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.center)
                                if button.link != nil {
                                    Image(systemName: "arrow.up.forward")
                                        .font(.caption2.weight(.bold))
                                }
                            }
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(tint)
                            .frame(maxWidth: .infinity, minHeight: 36)
                            .padding(.horizontal, 8)
                            .background(tint.opacity(0.14), in: .rect(cornerRadius: 12))
                            .contentShape(.rect(cornerRadius: 12))
                        }
                        .buttonStyle(KeyboardButtonStyle())
                        .accessibilityLabel(button.text)
                        .accessibilityHint(button.link != nil ? L("Открывает ссылку") : L("Отправляет боту"))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
    }
}

/// Нажатие на кнопку клавиатуры: чуть темнее и меньше, отпускание — пружинкой.
private struct KeyboardButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.6 : 1)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.snappy(duration: 0.18), value: configuration.isPressed)
    }
}

/// Пометка «БОТ» рядом с именем в списке чатов и в профиле.
struct BotTag: View {
    var body: some View {
        Text("БОТ")
            .font(.system(size: 10, weight: .bold))
            .foregroundStyle(.white)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(.tint, in: .capsule)
            .accessibilityLabel("Бот")
    }
}

/// Пустой чат с ботом: что бот умеет и кнопка «Запустить» (отправляет `/start`).
struct BotEmptyState: View {
    var name: String
    var info: BotInfo?
    var onStart: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label(name, systemImage: "cpu")
        } description: {
            Text(description)
        } actions: {
            Button("Запустить", action: onStart)
                .buttonStyle(.borderedProminent)
        }
    }

    private var description: String {
        if let text = info?.description, !text.isEmpty { return text }
        return L("Нажмите «Запустить», чтобы начать разговор с ботом.")
    }
}

/// Подсказки команд: нажатие сразу отправляет «/команду», как в Telegram.
/// Больше пяти строк прокручиваются.
struct CommandSuggestions: View {
    var commands: [BotCommand]
    var onPick: (BotCommand) -> Void

    private static let rowHeight: CGFloat = 38
    private static let visibleRows = 5

    var body: some View {
        Group {
            if commands.count > Self.visibleRows {
                ScrollView {
                    rows
                }
                .frame(height: CGFloat(Self.visibleRows) * Self.rowHeight + 8)
            } else {
                rows
            }
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
    }

    private var rows: some View {
        VStack(spacing: 0) {
            ForEach(commands) { command in
                Button { onPick(command) } label: {
                    HStack(spacing: 10) {
                        Text("/\(command.command)")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.tint)
                        Text(command.description)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .contentShape(.rect)
                }
                .buttonStyle(CommandRowStyle())
                .accessibilityLabel(L("Команда %@. %@", "\(command.command)", "\(command.description)"))
            }
        }
        .padding(.vertical, 4)
    }
}

/// Строка подсказки: при нажатии подсвечивается на всю ширину.
private struct CommandRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(Color.primary.opacity(configuration.isPressed ? 0.08 : 0))
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
