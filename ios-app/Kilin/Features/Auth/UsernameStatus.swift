import Foundation

/// Проверка логина на сервере по мере ввода.
enum UsernameStatus: Equatable {
    case idle, checking, available, taken(String)
}
