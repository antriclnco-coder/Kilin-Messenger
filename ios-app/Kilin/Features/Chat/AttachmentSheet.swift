import AVFoundation
import Photos
import SwiftUI

/// Что выбрали в листе вложений. Выполняет панель ввода — уже после
/// закрытия листа: так «Файлы» и системная медиатека не спорят с листом
/// за показ, а отправка идёт с индикатором на кнопке «+».
enum AttachmentAction {
    case sendAssets([PHAsset])
    case sendCaptured(CameraPicker.Result)
    case openFiles
    case openPhotoPicker
}

/// Лист «+» в чате: свежие фото и видео сеткой, камера первой плиткой,
/// выбор нескольких с номерами, подпись и отправка.
/// Сетка — контент, без стекла; шапка и нижняя панель — навигационный
/// слой, на стекле, как панель ввода в чате.
struct AttachmentSheet: View {
    /// Подпись — это черновик чата: что начали писать, уйдёт с фото.
    @Binding var caption: String
    var onAction: (AttachmentAction) -> Void

    static let maxSelection = 10

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.displayScale) private var displayScale
    @Environment(ThemeStore.self) private var themes
    private var accent: Color { themes.current.accentColor }

    @State private var library = PhotoLibrary()
    @State private var selection: [PHAsset] = []
    @State private var limitHits = 0
    @State private var gridWidth: CGFloat = 0
    @State private var scrollPosition = ScrollPosition(edge: .top)
    @State private var showCamera = false
    @State private var captured: CameraPicker.Result?
    @State private var cameraAvailable = UIImagePickerController.isSourceTypeAvailable(.camera)
    @State private var previewAllowed = CameraPreview.isAuthorized
    @Namespace private var glass

    private static let spacing: CGFloat = 2

    var body: some View {
        NavigationStack {
            content
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
                .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
        }
        .task { await library.start() }
        .onDisappear { library.stop() }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            previewAllowed = CameraPreview.isAuthorized
            Task { await library.refreshAccess() }
        }
        .fullScreenCover(isPresented: $showCamera, onDismiss: cameraClosed) {
            CameraPicker { captured = $0 }
                .ignoresSafeArea()
        }
        .sensoryFeedback(.selection, trigger: selection.count)
        .sensoryFeedback(.warning, trigger: limitHits)
        .animation(.snappy, value: selection.isEmpty)
    }

    // MARK: Содержимое

    @ViewBuilder
    private var content: some View {
        switch library.access {
        case .notDetermined:
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .denied:
            noAccess
        case .limited, .full:
            grid
        }
    }

    private var columnCount: Int {
        max(3, Int(gridWidth / 130))
    }

    /// Сторона плитки в пикселях — под неё просим миниатюры.
    /// Пока ширина не измерена — с запасом под iPhone, потом уточнится.
    private var thumbnailSide: CGFloat {
        let count = CGFloat(columnCount)
        let side = (gridWidth - Self.spacing * (count - 1)) / count
        return (side > 1 ? side : 140) * displayScale
    }

    private var grid: some View {
        ScrollView {
            if library.access == .limited {
                limitedBanner
            }
            // Номера и выборка — из одного снимка медиатеки.
            let assets = library.assets
            LazyVGrid(
                columns: Array(repeating: GridItem(.flexible(), spacing: Self.spacing), count: columnCount),
                spacing: Self.spacing
            ) {
                if cameraAvailable {
                    cameraTile
                }
                ForEach(0..<assets.count, id: \.self) { index in
                    let asset = assets.object(at: index)
                    let position = order(of: asset)
                    Button {
                        toggle(asset)
                    } label: {
                        AssetCell(asset: asset, library: library, side: thumbnailSide, order: position, accent: accent)
                    }
                    .buttonStyle(.plain)
                    // Долгое нажатие — крупный предпросмотр (видео играет) и действия.
                    .contextMenu {
                        Button(
                            position == nil ? L("Выбрать") : L("Убрать из выбранных"),
                            systemImage: position == nil ? "checkmark.circle" : "circle"
                        ) { toggle(asset) }
                        if selection.isEmpty {
                            Button("Отправить", systemImage: "arrow.up.circle") { finish(.sendAssets([asset])) }
                        }
                    } preview: {
                        AssetPreview(asset: asset, library: library)
                    }
                    .accessibilityLabel(AssetCell.accessibilityLabel(for: asset))
                    .accessibilityValue(AssetCell.accessibilityValue(for: position))
                    .accessibilityAddTraits(position != nil ? .isSelected : [])
                }
            }
            if assets.count == 0 {
                Text(library.access == .limited
                     ? L("Kilin пока не видит ни одного фото. Нажмите «Изменить» и выберите, какие показать.")
                     : L("В этом альбоме нет фото и видео."))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(24)
            }
        }
        .scrollPosition($scrollPosition)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { gridWidth = $0 }
        .overlay {
            if library.assets.count == 0, !cameraAvailable {
                ContentUnavailableView("Здесь пока пусто", systemImage: "photo.on.rectangle")
            }
        }
    }

    /// Первая плитка — камера: живой видоискатель, если доступ уже есть.
    private var cameraTile: some View {
        Button {
            showCamera = true
        } label: {
            Color.black
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if previewAllowed {
                        CameraPreview(isRunning: !showCamera && scenePhase == .active)
                    }
                }
                .overlay {
                    Image(systemName: "camera.fill")
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.4), radius: 4)
                }
                .clipped()
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Камера")
        .accessibilityHint("Снять фото или видео")
    }

    private var limitedBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "photo.on.rectangle")
                .foregroundStyle(accent)
            Text("Kilin видит только выбранные вами фото")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Button("Изменить") { library.manageLimitedSelection() }
                .font(.footnote.weight(.semibold))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var noAccess: some View {
        ContentUnavailableView {
            Label("Нет доступа к фото", systemImage: "photo.on.rectangle.angled")
        } description: {
            Text("Разрешите Kilin доступ к медиатеке в Настройках или выберите фото вручную.")
        } actions: {
            Button("Открыть Настройки") {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            }
            .buttonStyle(.glassProminent)
            Button("Выбрать фото") { finish(.openPhotoPicker) }
        }
    }

    // MARK: Шапка

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button("Закрыть", systemImage: "xmark") { dismiss() }
        }
        ToolbarItem(placement: .principal) {
            if library.access.canRead, library.albums.count > 1 {
                albumMenu
            } else {
                Text(library.album.title).font(.headline)
            }
        }
    }

    /// «Недавние ⌄» — выбор альбома, как в «Фото».
    private var albumMenu: some View {
        Menu {
            Picker("Альбом", selection: Binding(get: { library.album }, set: { pick($0) })) {
                ForEach(library.albums) { album in
                    Text(album.title).tag(album)
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(library.album.title)
                    .font(.headline)
                Image(systemName: "chevron.down")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
        }
        .accessibilityLabel(L("Альбом: %@", "\(library.album.title)"))
    }

    // MARK: Нижняя панель

    /// Ничего не выбрано — источники (галерея, камера, файлы);
    /// выбрано — подпись и «Отправить», как панель ввода в чате.
    private var bottomBar: some View {
        GlassEffectContainer(spacing: 10) {
            if selection.isEmpty {
                sourceBar
            } else {
                sendBar
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    private var sourceBar: some View {
        HStack(spacing: 0) {
            sourceButton(L("Галерея"), systemImage: "photo.fill.on.rectangle.fill", selected: true) {
                withAnimation(.snappy) { scrollPosition.scrollTo(edge: .top) }
            }
            if cameraAvailable {
                sourceButton(L("Камера"), systemImage: "camera") { showCamera = true }
            }
            sourceButton(L("Файлы"), systemImage: "folder") { finish(.openFiles) }
        }
        .padding(4)
        .glassEffect(.regular.interactive(), in: .capsule)
        .glassEffectID("bar", in: glass)
    }

    private func sourceButton(
        _ title: String,
        systemImage: String,
        selected: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 2) {
                Image(systemName: systemImage)
                    .font(.system(size: 19, weight: .semibold))
                    .frame(height: 24)
                Text(title)
                    .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(selected ? accent : Color.primary)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background {
                if selected {
                    Capsule().fill(accent.opacity(0.16))
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var sendBar: some View {
        HStack(alignment: .bottom, spacing: 10) {
            TextField("Добавить подпись", text: $caption, axis: .vertical)
                .lineLimit(1...4)
                .padding(.horizontal, 16)
                .padding(.vertical, 11)
                .frame(minHeight: 44)
                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
                .glassEffectID("bar", in: glass)

            Button {
                finish(.sendAssets(selection))
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .glassEffect(.regular.tint(accent).interactive(), in: .circle)
            .glassEffectID("send", in: glass)
            .overlay(alignment: .topTrailing) {
                Text("\(selection.count)")
                    .font(.caption2.weight(.bold))
                    .monospacedDigit()
                    .foregroundStyle(accent)
                    .padding(.horizontal, 5)
                    .frame(minWidth: 18, minHeight: 18)
                    .background(Capsule().fill(Color.white))
                    .offset(x: 5, y: -5)
                    .contentTransition(.numericText())
                    .animation(.snappy, value: selection.count)
                    .accessibilityHidden(true)
            }
            .accessibilityLabel(L("Отправить, выбрано %@", "\(selection.count)"))
        }
    }

    // MARK: Действия

    private func order(of asset: PHAsset) -> Int? {
        selection.firstIndex { $0.localIdentifier == asset.localIdentifier }.map { $0 + 1 }
    }

    private func toggle(_ asset: PHAsset) {
        if let index = selection.firstIndex(where: { $0.localIdentifier == asset.localIdentifier }) {
            selection.remove(at: index)
        } else if selection.count < Self.maxSelection {
            selection.append(asset)
        } else {
            limitHits += 1
        }
    }

    private func pick(_ album: PhotoLibrary.Album) {
        library.select(album)
        scrollPosition.scrollTo(edge: .top)
    }

    private func cameraClosed() {
        guard let captured else { return }
        self.captured = nil
        finish(.sendCaptured(captured))
    }

    private func finish(_ action: AttachmentAction) {
        onAction(action)
        dismiss()
    }
}

/// Плитка фото/видео: миниатюра, длительность видео и кружок выбора
/// с порядковым номером.
private struct AssetCell: View {
    let asset: PHAsset
    let library: PhotoLibrary
    let side: CGFloat
    let order: Int?
    let accent: Color

    @State private var image: UIImage?

    private var isVideo: Bool { asset.mediaType == .video }

    var body: some View {
        Color(uiColor: .secondarySystemFill)
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                }
            }
            .clipped()
            .overlay(alignment: .bottomLeading) {
                if isVideo {
                    Text(Formatters.duration(asset.duration))
                        .font(.caption2.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.5), radius: 2)
                        .padding(6)
                }
            }
            .overlay(alignment: .topTrailing) {
                SelectionBadge(order: order, accent: accent)
                    .padding(6)
            }
            .contentShape(Rectangle())
            // Плитки сетки переиспользуются по номеру: другая фотография
            // или другой размер — заново.
            .task(id: "\(asset.localIdentifier)|\(Int(side))") {
                image = nil
                for await thumbnail in library.thumbnails(for: asset, side: side) {
                    image = thumbnail
                }
            }
    }

    static func accessibilityLabel(for asset: PHAsset) -> String {
        asset.mediaType == .video ? L("Видео, %@", "\(Formatters.duration(asset.duration))") : L("Фото")
    }

    static func accessibilityValue(for order: Int?) -> String {
        guard let order else { return "" }
        return L("Выбрано, %@", "\(order)")
    }
}

/// Кружок выбора: пустой с белой обводкой или с номером в цвете акцента.
private struct SelectionBadge: View {
    var order: Int?
    var accent: Color

    var body: some View {
        ZStack {
            if let order {
                Circle().fill(accent)
                Text("\(order)")
                    .font(.system(size: 13, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            } else {
                Circle().fill(Color.black.opacity(0.18))
                Circle().strokeBorder(Color.white, lineWidth: 1.5)
            }
        }
        .frame(width: 24, height: 24)
        .shadow(color: .black.opacity(0.25), radius: 2, y: 1)
        .animation(.bouncy, value: order)
    }
}

/// Крупный предпросмотр по долгому нажатию: фото целиком, видео играет без звука.
private struct AssetPreview: View {
    let asset: PHAsset
    let library: PhotoLibrary

    @State private var image: UIImage?
    @State private var player: AVPlayer?

    /// Размер под пропорции снимка, в пределах 340×460.
    private var size: CGSize {
        let width = CGFloat(max(asset.pixelWidth, 1)), height = CGFloat(max(asset.pixelHeight, 1))
        let scale = min(340 / width, 460 / height)
        return CGSize(width: (width * scale).rounded(), height: (height * scale).rounded())
    }

    var body: some View {
        ZStack {
            Color.black
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
            } else {
                ProgressView().tint(.white)
            }
            if let player {
                PlayerLayerView(player: player)
            }
        }
        .frame(width: size.width, height: size.height)
        .task {
            for await thumbnail in library.thumbnails(for: asset, side: 1200) {
                image = thumbnail
            }
            guard asset.mediaType == .video, let item = await PhotoLibrary.playerItem(for: asset) else { return }
            let player = AVPlayer(playerItem: item)
            player.isMuted = true
            self.player = player
            player.play()
        }
        .onDisappear { player?.pause() }
    }
}

/// Слой проигрывателя без системных контролов — для предпросмотра.
private struct PlayerLayerView: UIViewRepresentable {
    let player: AVPlayer

    func makeUIView(context: Context) -> PlayerView {
        let view = PlayerView()
        view.playerLayer.player = player
        view.playerLayer.videoGravity = .resizeAspect
        return view
    }

    func updateUIView(_ view: PlayerView, context: Context) {
        view.playerLayer.player = player
    }

    final class PlayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}
