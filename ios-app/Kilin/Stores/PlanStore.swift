import Foundation
import Observation

/// Тарифы Kilin Plus: каталог, текущий тариф и «сообщить об открытии».
/// Каталог отдаёт сервер (`GET /api/plan`); пока он не ответил и на серверах
/// без этого маршрута показывается встроенный (`PlanOverview.fallback`) —
/// экран Plus не остаётся пустым. Покупки пока нет: кнопка неактивна.
@MainActor
@Observable
final class PlanStore {
    private(set) var overview: PlanOverview
    /// Ответ сервера получен (иначе на экране встроенный каталог).
    private(set) var isLoaded = false
    private(set) var savingNotify = false

    @ObservationIgnored private let api: APIClient
    /// «Показывать экран тарифов» помним между запусками: он общий для всех
    /// аккаунтов, а спрашивать сервер каждый раз ради строки в настройках незачем.
    private static let visibleKey = "kilin.plans.visible"

    init(api: APIClient) {
        self.api = api
        overview = Self.initialOverview()
    }

    /// Оплаты (StoreKit) в приложении пока нет — что бы ни ответил сервер,
    /// кнопка покупки остаётся неактивной. Станет true вместе с оплатой.
    nonisolated static let purchaseImplemented = false

    var hasPlus: Bool { overview.hasPlus }
    var canPurchase: Bool { overview.purchase.available }

    func load() async {
        do {
            let fresh = try await api.planOverview()
            overview = fresh
            isLoaded = true
            UserDefaults.standard.set(fresh.visible, forKey: Self.visibleKey)
        } catch {
            // Нет сети или старый сервер: остаёмся на том, что показываем.
        }
    }

    /// Включить или выключить «сообщить об открытии»; при ошибке значение
    /// возвращается назад, а ошибка — вызывающему.
    func setNotify(_ enabled: Bool) async throws {
        guard !savingNotify, enabled != overview.notify else { return }
        let previous = overview.notify
        overview.notify = enabled
        savingNotify = true
        defer { savingNotify = false }
        do {
            try await api.setPlanNotify(enabled)
        } catch {
            overview.notify = previous
            throw error
        }
    }

    /// Смена аккаунта: тариф и счётчики — личные, каталог остаётся встроенным
    /// до ответа сервера.
    func reset() {
        overview = Self.initialOverview()
        isLoaded = false
    }

    private static func initialOverview() -> PlanOverview {
        var initial = PlanOverview.fallback
        if let visible = UserDefaults.standard.object(forKey: visibleKey) as? Bool {
            initial.visible = visible
        }
        return initial
    }
}
