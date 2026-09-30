import SwiftUI
import AVKit

/// Экран разговора внутри приложения. Фон — аватар собеседника, размытый
/// в цвета его палитры; кнопки — стекло (.clear поверх насыщенного фона).
struct CallScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        let calls = app.calls
        ZStack {
            background(for: calls.current?.style ?? .empty, name: calls.current?.name ?? "")

            VStack(spacing: 18) {
                HStack {
                    Button {
                        calls.isScreenPresented = false
                    } label: {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 17, weight: .semibold))
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.white)
                    .glassEffect(.clear.interactive(), in: .circle)
                    .accessibilityLabel("Свернуть")
                    Spacer()
                    qualityBadge(calls.quality, active: calls.phase == .active)
                }
                .padding(.horizontal, 20)

                Spacer()

                AvatarView(name: calls.current?.name ?? "", style: calls.current?.style ?? .empty, size: 140)
                    .shadow(color: .black.opacity(0.25), radius: 20, y: 10)
                    .phaseAnimator([1.0, 1.06], trigger: calls.phase) { view, scale in
                        view.scaleEffect(isRinging(calls.phase) ? scale : 1)
                    } animation: { _ in .easeInOut(duration: 0.9) }

                Text(calls.current?.name ?? "")
                    .font(.largeTitle.weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)

                Group {
                    if calls.phase == .active {
                        CallTimerText(startedAt: calls.current?.startedAt, fallback: calls.statusText)
                    } else {
                        Text(calls.statusText)
                    }
                }
                .font(.title3.monospacedDigit())
                .foregroundStyle(.white.opacity(0.85))

                Spacer()

                controls(calls)
                    .padding(.bottom, 40)
            }
            .padding(.top, 12)
        }
        .preferredColorScheme(.dark)
        .sensoryFeedback(.impact, trigger: calls.phase)
    }

    private func isRinging(_ phase: CallManager.Phase) -> Bool {
        if case .ringing = phase { return true }
        return phase == .connecting
    }

    @ViewBuilder
    private func background(for style: AvatarStyle, name: String) -> some View {
        ZStack {
            if let dataURL = style.avatar, let image = DataURL.image(dataURL) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .blur(radius: 60)
            } else if let fill = Palette.background(for: style) {
                Rectangle().fill(fill)
            } else {
                Rectangle().fill(Palette.fallbackColor(for: name).gradient)
            }
            Color.black.opacity(0.35)
        }
        .ignoresSafeArea()
    }

    private func qualityBadge(_ quality: CallManager.Quality, active: Bool) -> some View {
        let (text, symbol, color): (String, String, Color) = switch quality {
        case .good: (L("Хорошая связь"), "wifi", .green)
        case .weak: (L("Слабая связь"), "wifi.exclamationmark", .yellow)
        case .lost: (L("Нет связи"), "wifi.slash", .red)
        }
        return Label(text, systemImage: symbol)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .glassEffect(.clear, in: .capsule)
            .opacity(active ? 1 : 0)
    }

    @ViewBuilder
    private func controls(_ calls: CallManager) -> some View {
        GlassEffectContainer(spacing: 24) {
            HStack(spacing: 28) {
                if calls.phase == .ringing(incoming: true) {
                    roundButton("phone.down.fill", label: L("Отклонить"), tint: .red) { calls.hangUp() }
                    roundButton("phone.fill", label: L("Ответить"), tint: .green) { calls.answer() }
                } else {
                    roundButton(calls.muted ? "mic.slash.fill" : "mic.fill", label: calls.muted ? L("Включить микрофон") : L("Выключить микрофон"), tint: calls.muted ? .white : nil) {
                        calls.toggleMute()
                    }
                    roundButton(calls.speaker ? "speaker.wave.3.fill" : "speaker.fill", label: L("Динамик"), tint: calls.speaker ? .white : nil) {
                        calls.toggleSpeaker()
                    }
                    RoutePicker()
                        .frame(width: 72, height: 72)
                        .glassEffect(.clear.interactive(), in: .circle)
                        .accessibilityLabel("Аудиовыход")
                    roundButton("phone.down.fill", label: L("Завершить"), tint: .red) { calls.hangUp() }
                }
            }
        }
    }

    private func roundButton(_ symbol: String, label: String, tint: Color?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(tint == .white ? Color.black : Color.white)
                .frame(width: 72, height: 72)
                .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.plain)
        .glassEffect(tint.map { Glass.regular.tint($0).interactive() } ?? Glass.clear.interactive(), in: .circle)
        .accessibilityLabel(label)
    }
}

/// Системный выбор аудиовыхода (AirPods, динамик, CarPlay).
private struct RoutePicker: UIViewRepresentable {
    func makeUIView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.tintColor = .white
        view.activeTintColor = .white
        view.prioritizesVideoDevices = false
        return view
    }

    func updateUIView(_ uiView: AVRoutePickerView, context: Context) {}
}
