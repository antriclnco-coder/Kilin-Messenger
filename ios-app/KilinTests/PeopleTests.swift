import Testing
import Foundation
@testable import Kilin

@Suite("Имена, телефоны, контакты")
struct PeopleTests {
    @Test func composesAndFormatsRussianNumber() {
        #expect(PhoneCountry.ru.phone(local: "912 345-67-89") == "+79123456789")
        // Номер вставили целиком — с восьмёркой или с кодом страны.
        #expect(PhoneCountry.ru.localDigits(from: "8 (912) 345-67-89") == "9123456789")
        #expect(PhoneCountry.ru.localDigits(from: "+7 912 345 67 89") == "9123456789")
        #expect(PhoneCountry.ru.format(local: "9123456789") == "912 345-67-89")
        #expect(PhoneCountry.ru.phone(local: "91234") == nil)
    }

    @Test func formatsUkrainianAndBelarusianNumbers() {
        #expect(PhoneCountry.ua.format(local: "501234567") == "50 123 45 67")
        #expect(PhoneCountry.by.format(local: "291234567") == "29 123-45-67")
        #expect(PhoneCountry.display("+380501234567") == "+380 50 123 45 67")
        #expect(PhoneCountry.display("+375291234567") == "+375 29 123-45-67")
    }

    @Test func recognisesCountryOfStoredNumber() {
        #expect(PhoneCountry.of("+79123456789") == .ru)
        #expect(PhoneCountry.of("+380501234567") == .ua)
        #expect(PhoneCountry.of("+375291234567") == .by)
        #expect(PhoneCountry.of("+4915112345678") == nil)
        let draft = PhoneDraft(phone: "+375291234567")
        #expect(draft.country == .by)
        #expect(draft.local == "291234567")
        #expect(!draft.isIncomplete)
    }

    @Test func joinsFullName() {
        #expect(PersonName.full("Анна", "") == "Анна")
        #expect(PersonName.full(" Анна ", "Иванова") == "Анна Иванова")
        #expect(PersonName.full("", nil) == nil)
        #expect(PersonName.clean("  Анна   Мария ") == "Анна Мария")
    }

    @Test func decodesProfileWithNameAndContact() throws {
        let json = """
        {"own":false,"profile":{"username":"anna","firstName":"Анна","lastName":"Иванова",
        "fullName":"Анна Иванова","phone":"+79123456789","bio":"","avatar":null,"emoji":null,
        "color":null,"gradient":null,"memberSince":1780000000000,"online":false,
        "lastSeenAt":null,"isContact":true}}
        """
        let response = try JSONDecoder().decode(PublicProfileResponse.self, from: Data(json.utf8))
        #expect(response.profile.displayName == "Анна Иванова")
        #expect(response.profile.isContact)
        #expect(response.profile.phone == "+79123456789")
    }

    @Test func oldProfileWithoutNameNeedsSetupOnlyWithoutUsername() throws {
        let old = try JSONDecoder().decode(MyProfile.self, from: Data(#"{"username":"bob","bio":""}"#.utf8))
        #expect(!old.needsSetup)
        #expect(old.displayName == "bob")
        let fresh = try JSONDecoder().decode(
            MyProfile.self,
            from: Data(#"{"username":"bob","firstName":"","bio":"","needsSetup":true}"#.utf8)
        )
        #expect(fresh.needsSetup)
    }
}
