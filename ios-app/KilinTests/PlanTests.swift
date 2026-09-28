import Testing
import Foundation
@testable import Kilin

@Suite("Тарифы Kilin Plus")
struct PlanTests {
    private func decode(_ json: String) throws -> PlanOverview {
        try JSONDecoder().decode(PlanOverview.self, from: Data(json.utf8))
    }

    @Test func decodesServerCatalog() throws {
        let json = """
        {"visible":true,"current":{"id":"free","until":null},
        "plans":[
          {"id":"free","name":"Бесплатный","tagline":"База","price":null,
           "features":[{"id":"chats","icon":"lock","title":"Чаты","text":"Сообщения"}]},
          {"id":"plus","name":"Kilin Plus","tagline":"Умнее","price":{"amount":349,"currency":"RUB","period":"month"},
           "features":[{"id":"smart","icon":"brain.head.profile","title":"Умный режим","text":"Точнее"}]}],
        "compare":[{"title":"Умный режим","free":"no","plus":"yes"}],
        "purchase":{"available":false,"note":"Покупка пока недоступна."},
        "footnote":"Условия позже","notify":true,
        "usage":{"answersToday":2,"answersMonth":40}}
        """
        let overview = try decode(json)
        #expect(overview.plus.price?.formatted == "349 ₽")
        #expect(overview.free.price == nil)
        #expect(!overview.purchase.available)
        #expect(overview.notify)
        #expect(overview.usage.answersMonth == 40)
        #expect(!overview.hasPlus)
        #expect(overview.compare.first?.plus == "yes")
    }

    @Test func fallsBackToBuiltInCatalogOnPartialResponse() throws {
        // Старый или неполный ответ не оставляет экран пустым.
        let overview = try decode("{}")
        #expect(overview.visible)
        #expect(overview.plus.price?.amount == 349)
        #expect(overview.plans.count == 2)
        #expect(!overview.compare.isEmpty)
        #expect(!overview.purchase.available)
        #expect(!overview.notify)
        #expect(overview.usage.answersToday == 0)
    }

    @Test func keepsServerVisibilityFlag() throws {
        #expect(try !decode(#"{"visible":false}"#).visible)
    }

    @Test func recognisesActivePlanAndItsEnd() throws {
        let overview = try decode(#"{"current":{"id":"plus","until":1790000000000}}"#)
        #expect(overview.hasPlus)
        #expect(overview.current.untilDate == Date(timeIntervalSince1970: 1_790_000_000))
    }

    @Test func builtInCatalogHasClosedPurchase() {
        let fallback = PlanOverview.fallback
        #expect(!fallback.purchase.available)
        #expect(!PlanStore.purchaseImplemented)
        // У каждой возможности есть значок и текст — экран не рисует пустых строк.
        for feature in fallback.plus.features {
            #expect(!feature.icon.isEmpty && !feature.title.isEmpty && !feature.text.isEmpty)
        }
    }
}
