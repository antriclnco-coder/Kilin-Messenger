import SwiftUI

/// Текст сообщения в Markdown (как на сервере: GFM + переносы строк).
/// Жирный, курсив, зачёркнутый, `код`, ссылки; блоки ``` — моноширинно.
struct MarkdownText: View {
    var text: String
    var foreground: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(Self.blocks(text).enumerated()), id: \.offset) { _, block in
                switch block {
                case .code(let code):
                    Text(code)
                        .font(.system(.callout, design: .monospaced))
                        .foregroundStyle(foreground)
                        .padding(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(foreground.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                case .text(let plain):
                    Text(Self.attributed(plain))
                        .foregroundStyle(foreground)
                        .tint(foreground == .white ? .white : .accentColor)
                }
            }
        }
        .textSelection(.enabled)
    }

    enum Block { case text(String), code(String) }

    static func blocks(_ text: String) -> [Block] {
        let parts = text.components(separatedBy: "```")
        var result: [Block] = []
        for (index, part) in parts.enumerated() {
            if index % 2 == 1 {
                var code = part
                // Первая строка после ``` может быть языком — убираем её.
                if let newline = code.firstIndex(of: "\n"),
                   !code[..<newline].contains(" "), code[..<newline].count < 15 {
                    code = String(code[code.index(after: newline)...])
                }
                result.append(.code(code.trimmingCharacters(in: .newlines)))
            } else if !part.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                result.append(.text(part.trimmingCharacters(in: .newlines)))
            }
        }
        return result.isEmpty ? [.text(text)] : result
    }

    static func attributed(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            allowsExtendedAttributes: true,
            interpretedSyntax: .inlineOnlyPreservingWhitespace,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        var result = (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
        // Голые ссылки без разметки тоже делаем кликабельными.
        let plain = String(result.characters)
        if let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
            let range = NSRange(plain.startIndex..., in: plain)
            for match in detector.matches(in: plain, range: range) {
                guard let url = match.url,
                      let swiftRange = Range(match.range, in: plain),
                      let lower = AttributedString.Index(swiftRange.lowerBound, within: result),
                      let upper = AttributedString.Index(swiftRange.upperBound, within: result)
                else { continue }
                if result[lower..<upper].link == nil {
                    result[lower..<upper].link = url
                }
            }
        }
        return result
    }
}
