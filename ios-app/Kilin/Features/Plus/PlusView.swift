import SwiftUI

/// «Kilin Plus»: что входит в тариф, сравнение с бесплатным, цена. Обычный
/// экран настроек (List) — как «Конфиденциальность» и «Устройства». Покупка
/// пока недоступна: кнопка неактивна, вместо неё «Сообщить, когда откроется».
/// Каталог, цену и тексты отдаёт сервер (`PlanStore`).
struct PlusView: View {
    @Environment(AppModel.self) private var app

    @State private var notifyConfirmed = 0
    @State private var notifyError: String?

    private var overview: PlanOverview { app.plans.overview }

    var body: some View {
        List {
            header
            featuresSection
            compareSection
            if overview.usage.answersMonth > 0 { usageSection }
            purchaseSection
        }
        .navigationTitle("Kilin Plus")
        .navigationBarTitleDisplayMode(.inline)
        .task { await app.plans.load() }
        .alert("Не получилось сохранить", isPresented: notifyErrorShown, presenting: notifyError) { _ in
            Button("Понятно", role: .cancel) {}
        } message: { message in
            Text(message)
        }
    }

    // MARK: Части экрана

    private var header: some View {
        Section {
            VStack(spacing: 10) {
                KilinAvatarFace(size: 76)
                    .padding(10)
                    .background(
                        Circle().fill(
                            RadialGradient(
                                colors: [Color.accentColor.opacity(0.28), Color.accentColor.opacity(0)],
                                center: .center, startRadius: 4, endRadius: 64
                            )
                        )
                    )
                Text("Kilin Plus")
                    .font(.title.weight(.bold))
                Text(overview.plus.tagline)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                if overview.hasPlus {
                    Label("Подключён", systemImage: "checkmark.seal.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tint)
                        .padding(.horizontal, 12).padding(.vertical, 5)
                        .background(Color.accentColor.opacity(0.14), in: .capsule)
                } else if !overview.purchase.available {
                    Text("Скоро")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tint)
                        .padding(.horizontal, 12).padding(.vertical, 5)
                        .background(Color.accentColor.opacity(0.14), in: .capsule)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .listRowBackground(Color.clear)
            .accessibilityElement(children: .combine)
        }
    }

    private var featuresSection: some View {
        Section("Что входит") {
            ForEach(Array(overview.plus.features.enumerated()), id: \.element.id) { index, feature in
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(feature.title)
                        Text(feature.text)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                } icon: {
                    PlanIcon(systemName: feature.icon, color: Self.palette[index % Self.palette.count])
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var compareSection: some View {
        Section("Сравнение") {
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                Text(overview.free.name)
                    .frame(width: Self.column)
                Text("Plus")
                    .foregroundStyle(.tint)
                    .frame(width: Self.column)
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityHidden(true)
            ForEach(overview.compare) { row in
                HStack(spacing: 0) {
                    Text(row.title)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    cell(row.free)
                    cell(row.plus, highlighted: true)
                        .background(Color.accentColor.opacity(0.10), in: .rect(cornerRadius: 8))
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(L("%@: бесплатный — %@, Plus — %@", "\(row.title)", "\(spoken(row.free))", "\(spoken(row.plus))"))
            }
        }
    }

    private var usageSection: some View {
        Section("Ваш Kilin") {
            LabeledContent("Ответов сегодня", value: "\(overview.usage.answersToday)")
            LabeledContent("Ответов в этом месяце", value: "\(overview.usage.answersMonth)")
        }
    }

    private var purchaseSection: some View {
        Section {
            if overview.hasPlus {
                if let date = overview.current.untilDate {
                    LabeledContent("Активен до", value: date.formatted(date: .long, time: .omitted))
                }
            } else {
                LabeledContent("Стоимость") {
                    Text(L("%@ в месяц", overview.plus.price?.formatted ?? "—"))
                }
                Button(canBuy ? L("Подключить Plus") : L("Покупка пока недоступна")) {
                    // Оплаты в приложении пока нет: кнопка оживёт вместе со StoreKit.
                }
                .disabled(!canBuy)
                Toggle(isOn: notifyBinding) {
                    Text("Сообщить, когда откроется")
                }
                .disabled(app.plans.savingNotify)
                .sensoryFeedback(.success, trigger: notifyConfirmed) { _, _ in app.plans.overview.notify }
            }
        } footer: {
            Text(overview.footnote)
        }
    }

    // MARK: Ячейки сравнения

    private static let column: CGFloat = 84
    private static let palette: [Color] = [.blue, .purple, .orange, .green, .pink, .teal]

    @ViewBuilder
    private func cell(_ value: String, highlighted: Bool = false) -> some View {
        Group {
            switch value {
            case "yes":
                Image(systemName: "checkmark")
                    .fontWeight(.semibold)
                    .foregroundStyle(highlighted ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            case "no":
                Image(systemName: "minus")
                    .foregroundStyle(.tertiary)
            default:
                Text(value)
                    .font(.footnote)
                    .foregroundStyle(highlighted ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
            }
        }
        .frame(width: Self.column, height: 30)
    }

    private func spoken(_ value: String) -> String {
        switch value {
        case "yes": L("есть")
        case "no": L("нет")
        default: value
        }
    }

    // MARK: Данные и действия

    /// Купить можно, только если сервер разрешил и в приложении есть оплата.
    private var canBuy: Bool { app.plans.canPurchase && PlanStore.purchaseImplemented }

    private var notifyBinding: Binding<Bool> {
        Binding(
            get: { app.plans.overview.notify },
            set: { value in
                Task {
                    do {
                        try await app.plans.setNotify(value)
                        if value { notifyConfirmed += 1 }
                    } catch {
                        notifyError = error.localizedDescription
                    }
                }
            }
        )
    }

    private var notifyErrorShown: Binding<Bool> {
        Binding(
            get: { notifyError != nil },
            set: { if !$0 { notifyError = nil } }
        )
    }
}

/// Значок возможности: белый SF Symbol на цветной плашке — как значки
/// в системных настройках.
private struct PlanIcon: View {
    var systemName: String
    var color: Color

    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 32

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: size * 0.52, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(color.gradient, in: .rect(cornerRadius: size * 0.26))
            .accessibilityHidden(true)
    }
}
