import Foundation

/// Что сервер покажет в списке «Устройства»: модель, система, версия
/// приложения. Уходит заголовками `X-Kilin-*` с каждым запросом.
enum DeviceInfo {
    /// «iPhone 16 Pro» (только ASCII — это заголовок HTTP); незнакомая модель — «iPhone (iPhone19,1)».
    static let model: String = {
        let id = identifier
        if let name = names[id] { return name }
        if id.hasPrefix("iPad") { return "iPad" }
        if id.hasPrefix("iPhone") { return "iPhone (\(id))" }
        return id
    }()

    static let system: String = {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let os = identifier.hasPrefix("iPad") ? "iPadOS" : "iOS"
        return v.patchVersion > 0
            ? "\(os) \(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
            : "\(os) \(v.majorVersion).\(v.minorVersion)"
    }()

    static var app: String { "Kilin \(AppConfig.appVersion)" }

    /// Идентификатор железа вида «iPhone17,1» (на симуляторе — модель, которую он изображает).
    private static let identifier: String = {
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] {
            return simulated
        }
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { buffer in
            String(decoding: buffer.prefix { $0 != 0 }, as: UTF8.self)
        }
    }()

    private static let names: [String: String] = [
        "iPhone13,1": "iPhone 12 mini", "iPhone13,2": "iPhone 12",
        "iPhone13,3": "iPhone 12 Pro", "iPhone13,4": "iPhone 12 Pro Max",
        "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13",
        "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max",
        "iPhone14,6": "iPhone SE (3rd gen)",
        "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus",
        "iPhone15,2": "iPhone 14 Pro", "iPhone15,3": "iPhone 14 Pro Max",
        "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus",
        "iPhone16,1": "iPhone 15 Pro", "iPhone16,2": "iPhone 15 Pro Max",
        "iPhone17,3": "iPhone 16", "iPhone17,4": "iPhone 16 Plus",
        "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max",
        "iPhone17,5": "iPhone 16e",
    ]
}
