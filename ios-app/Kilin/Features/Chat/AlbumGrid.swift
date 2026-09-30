import SwiftUI

/// Раскладка альбома по рядам — та же, что в веб-версии (`albumRows`
/// в `src/app/chat/album.tsx`): 2 → [2], 3 → [1, 2], 4 → [2, 2],
/// дальше ряды по три, а остаток — парами сверху.
enum AlbumLayout {
    static func rows(_ count: Int) -> [Int] {
        switch count {
        case ...2: return [max(count, 0)]
        case 3: return [1, 2]
        case 4: return [2, 2]
        default:
            let lead: [Int] = switch count % 3 {
            case 1: [2, 2]
            case 2: [2]
            default: []
            }
            let rest = count - lead.reduce(0, +)
            return lead + Array(repeating: 3, count: rest / 3)
        }
    }

    /// Высота ряда: одна плитка — крупно, три — мельче.
    static func height(forRow size: Int, width: CGFloat) -> CGFloat {
        switch size {
        case 1: width * 0.62
        case 2: width * 0.5
        default: width * 0.34
        }
    }
}

/// Альбом в пузыре: фото и видео сеткой с зазором 2 pt, как в Telegram.
/// Нажатие на плитку открывает её в полноэкранном просмотре.
struct AlbumGrid: View {
    var items: [Message]
    var clipShape: AnyShape
    var onOpen: (Message) -> Void

    static let width: CGFloat = 260
    private static let spacing: CGFloat = 2

    var body: some View {
        let rows = AlbumLayout.rows(items.count)
        VStack(spacing: Self.spacing) {
            ForEach(Array(rows.enumerated()), id: \.offset) { row, size in
                let offset = rows.prefix(row).reduce(0, +)
                HStack(spacing: Self.spacing) {
                    ForEach(items[offset..<min(offset + size, items.count)]) { item in
                        AlbumTile(message: item) { onOpen(item) }
                    }
                }
                .frame(height: AlbumLayout.height(forRow: size, width: Self.width))
            }
        }
        .frame(width: Self.width)
        .clipShape(clipShape)
    }
}

/// Плитка альбома: картинка заполняет ячейку, у видео — значок «play».
private struct AlbumTile: View {
    var message: Message
    var onOpen: () -> Void

    @State private var image: UIImage?
    @State private var failed = false

    init(message: Message, onOpen: @escaping () -> Void) {
        self.message = message
        self.onOpen = onOpen
        // Из памяти — в первом же кадре, без мигания при прокрутке.
        _image = State(initialValue: MediaStore.shared.cachedImage(for: message))
    }

    private var isVideo: Bool { message.attachment?.kind == .video }

    var body: some View {
        Button(action: onOpen) {
            Rectangle()
                .fill(Color(.tertiarySystemFill))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                    } else if failed {
                        Image(systemName: "photo.badge.exclamationmark")
                            .foregroundStyle(.secondary)
                    } else {
                        ProgressView()
                    }
                }
                .overlay {
                    if isVideo {
                        Image(systemName: "play.fill")
                            .font(.body)
                            .foregroundStyle(.white)
                            .frame(width: 36, height: 36)
                            .background(.black.opacity(0.45), in: .circle)
                    }
                }
                .clipped()
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isVideo ? L("Видео, открыть") : L("Фото, открыть"))
        .task(id: message.id) { await load() }
    }

    private func load() async {
        // Своё фото получило id сервера — картинка уже на экране, грузить заново незачем.
        // (В общий кэш плитку не кладём: она мельче, чем нужно пузырю и просмотру.)
        if image != nil { return }
        var loaded: UIImage?
        if isVideo {
            loaded = await MediaStore.shared.videoPoster(for: message)
        } else if let local = message.localAttachmentURL {
            loaded = await Task.detached(priority: .userInitiated) {
                MediaStore.downsample(url: local, maxPixel: 700)
            }.value
        } else {
            loaded = await MediaStore.shared.image(for: message)
        }
        guard !Task.isCancelled else { return }
        image = loaded
        failed = loaded == nil
    }
}
