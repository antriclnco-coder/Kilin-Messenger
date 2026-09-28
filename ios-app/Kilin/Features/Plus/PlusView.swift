import SwiftUI

/// Экран «Kilin Plus»: что даёт тариф, сравнение с бесплатным, цена.
/// Покупка пока недоступна: кнопка неактивна, вместо неё — «Сообщить,
/// когда откроется» (интерес сохраняется на сервере). Каталог, цену и тексты
/// отдаёт сервер (`PlanStore`), поэтому меняются без новой сборки.
struct PlusView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var appeared = false
    @State private var notifyConfirmed = 0
    @State private var notifyError: String?

    private var overview: PlanOverview { app.plans.overview }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 26) {
                    hero
                    features
                    comparison
                    if overview.usage.answersMonth > 0 { usageCard }
                    Text(overview.footnote)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 8)
                }
                .padding(.horizontal, 20)
                .padding(.top, 4)
                .padding(.bottom, 24)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .scrollIndicators(.hidden)
            .background { PlusBackdrop().ignoresSafeArea() }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Закрыть", systemImage: "xmark") { dismiss() }
                }
            }
            .task { await app.plans.load() }
            .onAppear { appeared = true }
            .alert("Не получилось сохранить", isPresented: notifyErrorShown, presenting: notifyError) { _ in
                Button("Понятно", role: .cancel) {}
            } message: { message in
                Text(message)
            }
        }
    }

    // MARK: Шапка

    private var hero: some View {
        VStack(spacing: 10) {
            PlusMark(size: 96)
                .frame(height: 150)
            HStack(spacing: 8) {
                Text("Kilin")
                    .font(.system(.largeTitle, design: .rounded, weight: .bold))
                Text("Plus")
                    .font(.system(.largeTitle, design: .rounded, weight: .bold))
                    .foregroundStyle(PlusStyle.gradient)
            }
            Text(overview.plus.tagline)
                .font(.title3)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            statusChip
                .padding(.top, 2)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private var statusChip: some View {
        if overview.hasPlus {
            Label("Подключён", systemImage: "checkmark.seal.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(PlusStyle.gradient, in: .capsule)
        } else if !overview.purchase.available {
            Label("Скоро", systemImage: "clock")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(.thinMaterial, in: .capsule)
        }
    }

    // MARK: Возможности

    private var features: some View {
        VStack(spacing: 10) {
            ForEach(Array(overview.plus.features.enumerated()), id: \.element.id) { index, feature in
                PlusFeatureRow(feature: feature)
                    .opacity(appeared ? 1 : 0)
                    .offset(y: appeared || reduceMotion ? 0 : 16)
                    .animation(.spring(duration: 0.55, bounce: 0.2).delay(Double(index) * 0.06), value: appeared)
            }
        }
    }

    private var comparison: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Сравнение тарифов")
                .font(.title3.weight(.semibold))
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)
            PlusCompareTable(rows: overview.compare, freeName: overview.free.name)
        }
    }

    /// «Ваш Kilin»: сколько ответов уже получено — без рублей и лимитов.
    private var usageCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Ваш Kilin", systemImage: "sparkles")
                .font(.title3.weight(.semibold))
                .padding(.horizontal, 4)
                .accessibilityAddTraits(.isHeader)
            HStack(spacing: 0) {
                stat(overview.usage.answersToday, "Ответов сегодня")
                Divider().frame(height: 40)
                stat(overview.usage.answersMonth, "Ответов в этом месяце")
            }
            .padding(.vertical, 14)
            .background(.regularMaterial, in: .rect(cornerRadius: 20))
        }
    }

    private func stat(_ value: Int, _ title: String) -> some View {
        VStack(spacing: 2) {
            Text("\(value)")
                .font(.system(.title, design: .rounded, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(PlusStyle.gradient)
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    // MARK: Нижняя панель

    /// Цена и кнопка — плавающая панель на стекле. Пока покупки нет,
    /// кнопка неактивна и объясняет почему, а ниже — «сообщить об открытии».
    private var bottomBar: some View {
        VStack(spacing: 12) {
            if overview.hasPlus {
                activeCard
            } else {
                priceRow
                purchaseButton
                notifyToggle
            }
        }
        .padding(16)
        .glassEffect(.regular, in: .rect(cornerRadius: 30))
        .frame(maxWidth: 560)
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
        .frame(maxWidth: .infinity)
    }

    private var priceRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(overview.plus.price?.formatted ?? "—")
                .font(.system(.title, design: .rounded, weight: .bold))
            Text("в месяц")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    private var purchaseButton: some View {
        Button {
            // Оплаты в приложении пока нет: кнопка оживёт вместе со StoreKit.
        } label: {
            Text(canBuy ? "Подключить Plus" : "Покупка пока недоступна")
                .font(.headline)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .controlSize(.large)
        .tint(PlusStyle.violet)
        .disabled(!canBuy)
        .accessibilityHint(canBuy ? "" : overview.purchase.note)
    }

    private var notifyToggle: some View {
        Toggle(isOn: notifyBinding) {
            Label("Сообщить, когда откроется", systemImage: "bell")
                .font(.subheadline)
        }
        .disabled(app.plans.savingNotify)
        .sensoryFeedback(.success, trigger: notifyConfirmed)
        .accessibilityHint("Мы сохраним вашу просьбу и сообщим, когда тариф станет доступен")
    }

    private var activeCard: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.seal.fill")
                .font(.title2)
                .foregroundStyle(PlusStyle.gradient)
            VStack(alignment: .leading, spacing: 2) {
                Text("Kilin Plus подключён")
                    .font(.headline)
                if let date = overview.current.untilDate {
                    Text("Активен до \(date.formatted(date: .long, time: .omitted))")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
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
