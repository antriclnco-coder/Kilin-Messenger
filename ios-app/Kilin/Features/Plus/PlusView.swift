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
            VStack(spacing: 8) {
                KilinAvatarFace(size: 72)
                Text(overview.plus.tagline)
                    .font(.headline)
                    .multilineTextAlignment(.center)
                if overview.hasPlus {
                    Label("Подключён", systemImage: "checkmark.seal.fill")
                        .font(.subheadline)
                        .foregroundStyle(.tint)
                } else if !overview.purchase.available {
                    Text("Скоро")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
            .accessibilityElement(children: .combine)
        }
    }

    private var featuresSection: some View {
        Section("Что входит") {
            ForEach(overview.plus.features) { feature in
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(feature.title)
                        Text(feature.text)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                } icon: {
                    PlanIcon(systemName: feature.icon)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private var compareSection: some View {
        Section {
            ForEach(overview.compare) { row in
                LabeledContent {
                    HStack(spacing: 0) {
                        cell(row.free)
                        cell(row.plus, highlighted: true)
                    }
                } label: {
                    Text(row.title)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(row.title): бесплатный — \(spoken(row.free)), Plus — \(spoken(row.plus))")
            }
        } header: {
            HStack(spacing: 0) {
                Text("Сравнение")
                Spacer()
                Text(overview.free.name).frame(width: Self.column)
                Text("Plus").frame(width: Self.column)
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
                    Text("\(overview.plus.price?.formatted ?? "—") в месяц")
                }
                Button(canBuy ? "Подключить Plus" : "Покупка пока недоступна") {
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
        .frame(width: Self.column)
    }

    private func spoken(_ value: String) -> String {
        switch value {
        case "yes": "есть"
        case "no": "нет"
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

/// Значок возможности: контурный SF Symbol на мягкой плашке в цвет темы —
/// такой же, как у строк настроек (`SettingsIcon`).
private struct PlanIcon: View {
    var systemName: String

    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 30

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: size * 0.5, weight: .medium))
            .foregroundStyle(.tint)
            .frame(width: size, height: size)
            .background(Color.accentColor.opacity(colorScheme == .dark ? 0.22 : 0.14), in: .rect(cornerRadius: size * 0.28))
            .accessibilityHidden(true)
    }
}
