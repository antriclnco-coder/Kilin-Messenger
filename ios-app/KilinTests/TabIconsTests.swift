import Testing
import UIKit
@testable import Kilin

@MainActor
@Suite("Иконки вкладок")
struct TabIconsTests {
    @Test(arguments: TabGlyph.allCases)
    func animationStartsAndEndsAtRest(glyph: TabGlyph) {
        let rest = TabGlyphPose()
        let start = glyph.pose(at: 0)
        #expect(start.scale == rest.scale)
        #expect(start.angle == rest.angle)
        #expect(start.front == rest.front)

        // К концу анимации движение почти затухло: последний кадр — заливка
        // в покое, скачок не должен быть заметен.
        let end = glyph.pose(at: glyph.duration)
        #expect(abs(end.scale - 1) < 0.02)
        #expect(abs(end.angle) < 1)
        #expect(abs(end.head) < 0.15)
        #expect(abs(end.front - 1) < 0.02)
        #expect(abs(end.back - 1) < 0.02)
        #expect(end.waves.allSatisfy { $0.alpha == 0 })
        #expect(end.dots.allSatisfy { $0 == 0 })
    }

    @Test func tabsMapToGlyphs() {
        for glyph in TabGlyph.allCases {
            #expect(TabGlyph(glyph.tab) == glyph)
        }
        #expect(TabGlyph(.profile) == nil)
    }

    @Test func framesAreTemplatesOfTheSameSize() {
        let frames = TabIcons.frames(.calls, scale: 2)
        #expect(frames.count == Int((TabGlyph.calls.duration * TabIcons.framesPerSecond).rounded()) + 1)
        #expect(frames.allSatisfy { $0.size == CGSize(width: TabIcons.size, height: TabIcons.size) })
        #expect(frames.allSatisfy { $0.renderingMode == .alwaysTemplate })
        #expect(frames.last === TabIcons.filled(.calls, scale: 2))
    }

    @Test func avatarPopNeverGrowsPastItsFrame() {
        let steps = Int(TabMotion.avatarDuration * 60)
        for i in 0...steps {
            #expect(TabMotion.avatarScale(at: Double(i) / 60) <= 1)
        }
        #expect(TabMotion.avatarScale(at: 0) == 1)
    }
}
