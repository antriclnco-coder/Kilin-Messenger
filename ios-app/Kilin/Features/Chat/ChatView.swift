import SwiftUI

struct ChatView: View {
    @Environment(AppModel.self) private var app
    @Environment(ThemeStore.self) private var themes
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL

    @State private var store: ChatStore
    @State private var atBottom = true
    /// Сколько чужих сообщений пришло, пока лента прокручена вверх.
    @State private var unseenCount = 0
    @State private var viewer: MediaSelection?
    @State private var forwarding: Message?
    @State private var reporting: Message?
    @State private var deleting: Message?
    /// «Кто прочитал» своё сообщение в группе.
    @State private var readersOf: Message?
    /// Всплывающее окно от бота (`show_alert` в answerCallbackQuery).
    @State private var botAlert: String?
    @State private var strangerDismissed: Bool
    @State private var searching = false
    /// Сообщение, к которому надо прокрутить ленту, и подсветка после перехода.
    @State private var jumpTarget: String?
    @State private var highlightId: String?
    @State private var pinIndex = 0
    @State private var confirmClear = false
    /// Согласие на отправку переписки нейросети (только чат с Kilin).
    @State private var assistantConsent = AssistantConsent.isGiven
    /// Своё сообщение ушло, пока лента у низа: ждём, на сколько она вырастет.
    @State private var liftArmedAt: Date?
    /// На сколько лента выросла от отправки — строки доезжают вверх (`FeedLift`).
    @State private var lift = FeedLift.Pulse()
    /// Верх видимой области ленты — там прилипает заголовок дня.
    @State private var topInset: CGFloat = 0
    /// Расстояние до низа ленты: по нему выбирается длительность прокрутки вниз.
    @State private var metrics = FeedMetrics()

    init(chatId: String, app: AppModel) {
        _store = State(initialValue: ChatStore(chatId: chatId, api: app.api, myUsername: app.myUsername))
        _strangerDismissed = State(initialValue: LocalCache.isStrangerDismissed(chatId))
    }

    private var chat: ChatSummary? { app.chatList.chat(store.chatId) }
    private var isGroup: Bool { chat?.kind == .group }
    /// Канал: посты слева от имени канала, писать — только админам, под постом — просмотры.
    private var isChannel: Bool { chat?.kind == .channel || store.isChannel }
    /// Права на посты канала — по сводке чата (у не-каналов их нет).
    private var channelRights: ChannelPostRights? {
        guard let brief = chat?.channel else { return nil }
        return ChannelPostRights(brief)
    }
    /// «Системные уведомления»: только чтение.
    private var isSystem: Bool { chat?.isSystem == true || store.chatId.hasPrefix("sys:") }
    private var isBlocked: Bool {
        guard let chat, chat.isPersonal else { return false }
        return app.blocked.contains(chat.name)
    }
    /// Памятка «пишет вам впервые»: пока не закрыли и пока собеседник
    /// не заблокирован (тогда вместо поля ввода — своя плашка).
    private var showsStrangerNotice: Bool {
        guard let chat, chat.stranger, chat.isPersonal else { return false }
        return !strangerDismissed && !isBlocked
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                // Заголовок дня «прилипает» сверху, пока листаешь этот день.
                LazyVStack(spacing: 0, pinnedViews: .sectionHeaders) {
                    if store.hasEarlier {
                        Button("Показать ранние сообщения") {
                            Task { await store.loadEarlier() }
                        }
                        .buttonStyle(.glass)
                        .padding(.vertical, 12)
                    }

                    if store.loaded && store.timeline.isEmpty && !showsAssistantLive {
                        emptyState.padding(.top, store.isAssistant ? 32 : 80)
                    }

                    ForEach(store.sections) { day in
                        Section {
                            ForEach(day.rows) { row in
                                let launch = store.launch?.rowId == row.id ? store.launch : nil
                                // Строка перерисовывается, только если изменилось
                                // её сообщение: опрос раз в 2 с не трогает всю ленту.
                                MessageRow(
                                    message: row.message,
                                    isGroup: isGroup,
                                    isFirstInRun: row.first,
                                    isLastInRun: row.last,
                                    theme: themes.current,
                                    isPinned: store.pinned.contains { $0.id == row.message.id },
                                    isTranscribing: store.transcribing.contains(row.message.id),
                                    isHighlighted: highlightId == row.message.id,
                                    album: row.album,
                                    isAssistantReply: isAssistantReply(row.message),
                                    canRegenerate: canRegenerate(row.message),
                                    isNotice: isSystem,
                                    channel: channelRights,
                                    actions: actions
                                )
                                .equatable()
                                // Пост канала на экране — это просмотр (свои не считаются).
                                .onAppear {
                                    if isChannel, !row.message.isOwn, !row.message.isPending {
                                        store.viewed(row.message.id)
                                    }
                                }
                                // Своё только что отправленное вылетает из кнопки,
                                // остальные строки плавно уступают ему место.
                                .modifier(SendFlight(launch: launch))
                                // Чужое — проявляется. У Kilin живой пузырь сменяется готовым
                                // сообщением на том же месте: второе проявление дало бы мигание.
                                .modifier(IncomingArrival(arrivedAt: store.isAssistant ? nil : store.arrivals[row.message.id]))
                                .modifier(FeedLift(pulse: lift, isActive: launch == nil))
                                .id(row.id)
                            }
                        } header: {
                            DayHeader(date: day.date)
                                .modifier(FeedLift(pulse: lift, pinnedEdge: topInset))
                        }
                    }

                    if let assistant = store.assistant {
                        // Анимация — только у живого пузыря и ошибки, не у всей ленты.
                        VStack(spacing: 0) {
                            if showsAssistantLive {
                                AssistantLiveRow(phase: assistant.phase, text: assistant.text, theme: themes.current)
                            }
                            if let failure = assistant.failure {
                                AssistantFailureRow(message: failure) {
                                    Task { await store.regenerateAssistant() }
                                }
                            }
                        }
                        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: 0.3), value: showsAssistantLive)
                        .animation(.smooth(duration: 0.25), value: assistant.failure)
                    }

                    Color.clear.frame(height: 1).id(Self.bottomID)
                }
                .padding(.horizontal, 8)
                .padding(.top, 4)
                .padding(.bottom, 10)
            }
            .defaultScrollAnchor(.bottom)
            // Обои темы — контентный слой под лентой, бары остаются системными.
            .background { ChatWallpaper(theme: themes.current) }
            // Клавиатура, ответ/редактирование, рост поля ввода меняют высоту
            // видимой области — держим низ ленты над панелью ввода.
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            // Сверху и снизу — мягкий блюр вместо резкой границы у баров.
            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
            // Низ видимой области — с учётом отступа под панель ввода и клавиатуру:
            // иначе при подъёме клавиатуры лента на миг считала, что она «не внизу».
            // Граница «у низа» — с запасом в обе стороны (0 — у низа, 2 — далеко,
            // 1 — между ними, состояние не меняется): на границе кнопка «вниз» не мигает.
            .onScrollGeometryChange(for: Int.self) { geometry in
                let distance = geometry.contentSize.height - (geometry.visibleRect.maxY + geometry.contentInsets.bottom)
                if distance < ChatMotion.nearBottom { return 0 }
                return distance > ChatMotion.farFromBottom ? 2 : 1
            } action: { _, zone in
                if zone == 0 {
                    if !atBottom { atBottom = true }
                    unseenCount = 0
                } else if zone == 2, atBottom {
                    atBottom = false
                }
            }
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height - (geometry.visibleRect.maxY + geometry.contentInsets.bottom)
            } action: { _, distance in
                metrics.distanceToBottom = distance
            }
            // Стабильный id последней строки: подтверждение своего сообщения
            // сервером (локальный id → настоящий) не дёргает прокрутку.
            // У низа ленту держит `defaultScrollAnchor(.bottom, for: .sizeChanges)` —
            // своей анимированной прокрутки поверх неё не делаем (две сразу давали тряску).
            .onChange(of: store.sections.last?.rows.last?.id) { oldId, newId in
                guard oldId != nil, let last = store.timeline.last else { return }
                if atBottom {
                    // Своё с панели ввода или чужое (лента была у низа): лента сейчас
                    // вырастет и прыгнет вверх на высоту пузыря — этот прыжок сгладит
                    // `FeedLift`. У Kilin ответ растёт в живом пузыре — прыжка нет.
                    if !reduceMotion, let newId {
                        if last.isOwn {
                            if newId == store.launch?.rowId { liftArmedAt = .now }
                        } else if !store.isAssistant {
                            liftArmedAt = .now
                        }
                    }
                    proxy.scrollTo(Self.bottomID, anchor: .bottom)
                    if last.isOwn {
                        settleAtBottom(proxy, animated: false)
                    } else {
                        settleIncoming(proxy)
                    }
                } else if last.isOwn {
                    settleAtBottom(proxy, animated: true)
                } else {
                    unseenCount += 1
                }
            }
            // Прирост высоты ленты от своего сообщения = на сколько подвинулись
            // строки. Приходит в том же обновлении, что и вставка строки.
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height
            } action: { oldHeight, newHeight in
                guard let armed = liftArmedAt else { return }
                liftArmedAt = nil
                let grown = newHeight - oldHeight
                guard armed.timeIntervalSinceNow > -0.3, grown > 1, grown < 800 else { return }
                lift = FeedLift.Pulse(height: grown, token: lift.token + 1)
            }
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentInsets.top
            } action: { _, top in
                topInset = top
            }
            .overlay(alignment: .bottomTrailing) {
                scrollDownButton(proxy: proxy)
                    // Анимация — только у кнопки: на всей ленте она подхватывала
                    // подгрузку строк и отступ клавиатуры, и лента дёргалась.
                    .animation(reduceMotion ? .easeInOut(duration: 0.2) : ChatMotion.button, value: atBottom)
                    .animation(reduceMotion ? .easeInOut(duration: 0.2) : ChatMotion.button, value: unseenCount)
            }
            // Кружок пишется — видоискатель посреди ленты, как в Telegram.
            // Касаний не ловит: палец остаётся на кнопке записи.
            .overlay {
                // Анимация — только у видоискателя, не у всей ленты.
                ZStack {
                    if store.videoNote.isRecording {
                        VideoNoteRecordingOverlay(recorder: store.videoNote, accent: themes.current.accentColor)
                            .transition(.opacity)
                    }
                }
                .animation(.smooth(duration: 0.3), value: store.videoNote.isRecording)
            }
            // Закреплённые — стеклянная плашка под шапкой (навигационный слой).
            // safeAreaBar, а не safeAreaInset: блюр края ленты продолжается
            // под плашкой, и шапка с закрепом плавно переходят в сообщения.
            .safeAreaBar(edge: .top, spacing: 0) {
                PinnedBar(pinned: store.pinned, index: $pinIndex) { pin in
                    Task { await jump(to: pin.id) }
                } onUnpin: { pin in
                    Task { await store.unpin(pin.id) }
                }
                .animation(.snappy, value: store.pinned)
            }
            // Ответ Kilin растёт — у низа ленту держит якорь прокрутки.
            // Kilin начал отвечать, а лента не у низа — показываем начало ответа.
            .onChange(of: store.assistant?.isBusy) { _, busy in
                if busy == true, !atBottom {
                    scrollToBottom(proxy)
                }
            }
            .onChange(of: jumpTarget) { _, target in
                guard let target, let rowId = store.rowId(for: target) else { return }
                jumpTarget = nil
                Task {
                    // Едем к строке плавно, без первого мгновенного скачка. Ленивая
                    // лента не знает высот далёких строк и могла остановиться чуть
                    // мимо — вторая, короткая прокрутка доводит до центра. Рамка
                    // загорается, когда лента приехала: на ходу её никто не видит.
                    withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : ChatMotion.jump) {
                        proxy.scrollTo(rowId, anchor: .center)
                    }
                    try? await Task.sleep(for: .milliseconds(reduceMotion ? 240 : ChatMotion.jumpWait))
                    withAnimation(reduceMotion ? nil : ChatMotion.settle) { proxy.scrollTo(rowId, anchor: .center) }
                    highlightId = target
                    try? await Task.sleep(for: .seconds(1.6))
                    if highlightId == target { highlightId = nil }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if isBlocked, let chat {
                        BlockedComposer(username: chat.name)
                    } else if store.isAssistant && !assistantConsent {
                        AssistantConsentCard {
                            AssistantConsent.isGiven = true
                            withAnimation(.snappy) { assistantConsent = true }
                        }
                    } else if store.error == L("Чат не найден") {
                        EmptyView()
                    } else if isSystem {
                        SystemNoticeFooter(muted: chat?.muted ?? false) {
                            guard let chat else { return }
                            Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                        }
                    } else if let chat, chat.isChannel, !chat.canPost {
                        // Подписчик: вместо поля ввода — кнопка звука.
                        ChannelFooter(muted: chat.muted) {
                            Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                        }
                    } else {
                        // Памятка — над полем ввода, как в веб-версии: в начале
                        // длинной ленты её было не видно.
                        if showsStrangerNotice, let chat {
                            StrangerNotice(chat: chat, onDismiss: dismissStranger)
                                .padding(.horizontal, 12)
                                .padding(.bottom, 8)
                                .transition(strangerTransition)
                        }
                        // Подсказки новичкам — когда в чате уже есть сообщения.
                        if !showsStrangerNotice, !store.messages.isEmpty {
                            ChatTipsBanner()
                        }
                        ComposerView(store: store, isGroup: isGroup)
                    }
                }
                .animation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: 0.35), value: showsStrangerNotice)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .sensoryFeedback(.impact(weight: .light), trigger: strangerDismissed) { _, new in new }
        .toolbar { toolbarContent }
        // Таб-бар в чате на iPhone прячет стек, в котором открыт чат
        // (`hidesTabBar` в RootView): отсюда он возвращался только после
        // анимации «назад» и появлялся рывком.
        .onAppear {
            store.prepare()
            app.push.activeChatId = store.chatId
            app.chatList.markRead(store.chatId)
            store.isVisible = scenePhase == .active
            store.start()
        }
        // Открыли из поиска по всем чатам — сразу к найденному сообщению.
        .task {
            guard let target = app.pendingJump, target.chatId == store.chatId else { return }
            app.pendingJump = nil
            guard await store.ensureLoaded(fromEnd: target.fromEnd) else {
                store.error = L("Не удалось загрузить это сообщение")
                return
            }
            jumpTarget = target.messageId
        }
        .onDisappear {
            store.isVisible = false
            store.stop()
            if app.push.activeChatId == store.chatId { app.push.activeChatId = nil }
            VoicePlayer.shared.stop()
        }
        .onChange(of: scenePhase) { _, phase in
            store.isVisible = phase == .active
            if phase == .active { store.start() } else { store.stop() }
        }
        .fullScreenCover(item: $viewer) { selection in
            MediaPager(items: selection.items, selected: selection.selected)
        }
        .sheet(isPresented: $searching) {
            ChatSearchSheet(store: store) { hit in
                Task {
                    guard await store.ensureLoaded(fromEnd: hit.fromEnd) else {
                        store.error = L("Не удалось загрузить это сообщение")
                        return
                    }
                    jumpTarget = hit.id
                }
            }
        }
        .sheet(item: $forwarding) { message in
            ForwardView(message: message, store: store)
                .environment(app)
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $readersOf) { message in
            ReadersSheet(message: message, store: store)
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $reporting) { message in
            // Пост канала — от имени канала: жалоба уходит на пост и канал, а не на «логин» с названием.
            ReportView(chatId: store.chatId, messageId: message.id, username: message.isOwn || isChannel ? nil : message.sender)
                .environment(app)
                .presentationDetents([.medium])
        }
        .confirmationDialog("Очистить переписку с Kilin?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Очистить", role: .destructive) {
                Task { await store.clearAssistant() }
            }
        } message: {
            Text("Сообщения удалятся, и Kilin забудет этот разговор.")
        }
        .confirmationDialog(
            L("Удалить сообщение?"),
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible,
            presenting: deleting
        ) { message in
            Button(store.isAssistant ? L("Удалить") : L("Удалить у всех"), role: .destructive) {
                Task { await store.delete(message) }
            }
        }
        // Сообщения приходят без фото-аватарок (`compact=1`) — в группе их даёт список участников.
        .task(id: isGroup) {
            if isGroup { await store.loadMembersIfNeeded() }
        }
        .task(id: chat?.isBotChat == true) {
            if chat?.isBotChat == true { await store.loadBotInfoIfNeeded() }
        }
        .alert(
            botAlert ?? "",
            isPresented: Binding(get: { botAlert != nil }, set: { if !$0 { botAlert = nil } })
        ) {
            Button("OK", role: .cancel) { botAlert = nil }
        }
        .alert(
            L("Не получилось"),
            isPresented: Binding(
                get: { store.error != nil && store.error != L("Чат не найден") && store.loaded },
                set: { if !$0 { store.error = nil } }
            )
        ) {
            Button("OK", role: .cancel) { store.error = nil }
        } message: {
            Text(store.error ?? "")
        }
    }

    private static let bottomID = "chat-bottom"

    /// После своей отправки лента всегда уезжает к самому низу. Прокрутка —
    /// после раскладки новой строки: в момент вставки низ ленты ещё старый,
    /// и `scrollTo` останавливался на сообщение выше нового.
    /// У низа — без анимации (строки и так доезжают через `FeedLift`), только
    /// досылка, если якорь прокрутки не удержал низ. Выше — плавно, затем
    /// мягкая доводка (`scrollToBottom`).
    private func settleAtBottom(_ proxy: ScrollViewProxy, animated: Bool) {
        Task {
            try? await Task.sleep(for: .milliseconds(40))
            if animated {
                scrollToBottom(proxy)
            } else if !atBottom {
                proxy.scrollTo(Self.bottomID, anchor: .bottom)
            }
        }
    }

    /// Плавно вниз: чем дальше, тем дольше (`ChatMotion.scroll`). Ленивая лента
    /// уточняет высоты строк по пути и может остановиться чуть выше низа — тогда
    /// после прокрутки она так же мягко доезжает. Если человек за это время
    /// сам утащил ленту далеко вверх, доводки нет.
    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        let distance = metrics.distanceToBottom
        let animation = ChatMotion.scroll(distance: distance, reduceMotion: reduceMotion)
        withAnimation(animation) { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
        Task {
            let wait = reduceMotion ? 0.25 : ChatMotion.scrollDuration(distance: distance) + 0.06
            try? await Task.sleep(for: .seconds(wait))
            let rest = metrics.distanceToBottom
            guard rest > 2, rest < ChatMotion.farFromBottom * 2 else { return }
            withAnimation(reduceMotion ? nil : ChatMotion.settle) { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
        }
    }

    /// Пришло чужое сообщение, а лента была у низа. Якорь прокрутки держит низ сразу,
    /// но ленивая лента уточняет высоты строк позже — и последняя строка могла остаться
    /// видна не целиком. Плавная доводка до самого низа; если всё уже на месте — ничего
    /// не двигается.
    private func settleIncoming(_ proxy: ScrollViewProxy) {
        Task {
            try? await Task.sleep(for: .milliseconds(80))
            guard atBottom else { return }
            withAnimation(reduceMotion ? nil : ChatMotion.settle) {
                proxy.scrollTo(Self.bottomID, anchor: .bottom)
            }
        }
    }

    @ViewBuilder
    private func scrollDownButton(proxy: ScrollViewProxy) -> some View {
        if !atBottom {
            GlassIconButton(systemImage: "chevron.down", label: scrollDownLabel) {
                scrollToBottom(proxy)
            }
            .overlay(alignment: .top) {
                if unseenCount > 0 {
                    Text(unseenCount > 99 ? "99+" : "\(unseenCount)")
                        .font(.caption2.weight(.bold).monospacedDigit())
                        .contentTransition(.numericText(value: Double(unseenCount)))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 20, minHeight: 20)
                        .background(themes.current.accentColor, in: .capsule)
                        .offset(y: -10)
                        .accessibilityHidden(true)
                }
            }
            .padding(.trailing, 14)
            .padding(.bottom, 10)
            // Вырастает из правого нижнего угла и так же уходит — не «схлопывается» в центр.
            .transition(reduceMotion ? .opacity : .scale(scale: 0.5, anchor: .bottomTrailing).combined(with: .opacity))
        }
    }

    private var scrollDownLabel: String {
        unseenCount > 0 ? L("К последним сообщениям, новых: %@", "\(unseenCount)") : L("К последним сообщениям")
    }

    // MARK: Шапка

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        // По центру — стеклянная капсула: имя и статус («в сети», «печатает…»).
        ToolbarItem(placement: .principal) {
            Button(action: openInfo) {
                ChatTitlePill(
                    title: chat?.displayName ?? (store.isAssistant ? KilinAssistant.displayName : L("Чат")),
                    verified: chat?.isAssistant == true || store.isAssistant || isSystem
                ) {
                    subtitle
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint(isChannel ? L("Открыть сведения о канале") : L("Открыть профиль"))
        }
        .sharedBackgroundVisibility(.hidden)

        // Kilin: «Очистить переписку» — отдельной кнопкой в шапке, а не только в меню.
        if store.isAssistant && !(store.timeline.isEmpty && store.assistant?.isBusy != true) {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Очистить переписку", systemImage: "eraser") { confirmClear = true }
                    .labelStyle(.iconOnly)
            }
        }

        // Звонок — в профиле собеседника: в шапке остаются только «назад»
        // и аватар, поэтому капсула с именем стоит ровно по центру.
        // Справа — аватар: нажатие открывает профиль, долгое — меню чата.
        if let chat {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Поиск в чате", systemImage: "magnifyingglass") { searching = true }
                    Button(chat.muted ? L("Включить звук") : L("Без звука"), systemImage: chat.muted ? "bell" : "bell.slash") {
                        Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                    }
                    Button(chat.pinned ? L("Открепить чат") : L("Закрепить чат"), systemImage: chat.pinned ? "pin.slash" : "pin") {
                        Task { await app.chatList.setPinned(chat.id, !chat.pinned) }
                    }
                    if chat.kind == .group || chat.kind == .dm || chat.kind == .channel {
                        Button(chat.kind == .group ? L("О группе") : chat.kind == .channel ? L("О канале") : L("Профиль"), systemImage: "info.circle") { openInfo() }
                    }
                    if chat.isAssistant {
                        Button("Очистить переписку", systemImage: "trash", role: .destructive) { confirmClear = true }
                    }
                    if chat.isPersonal {
                        Button(isBlocked ? L("Разблокировать") : L("Заблокировать"), systemImage: "hand.raised") {
                            Task { await app.setBlocked(chat.name, !isBlocked) }
                        }
                    }
                } label: {
                    ChatAvatar(chat: chat, size: 38)
                } primaryAction: {
                    openInfo()
                }
                .accessibilityLabel(chat.kind == .group ? L("О группе") : chat.kind == .channel ? L("О канале") : L("Профиль"))
            }
            .sharedBackgroundVisibility(.hidden)
        }
    }

    @ViewBuilder
    private var subtitle: some View {
        if let assistant = store.assistant {
            // Kilin: статус по ходу ответа, а не «в сети».
            switch assistant.phase {
            case .thinking: TypingLabel(text: assistant.activity.map { "\($0)…" } ?? L("думает…"))
            case .waiting, .writing: TypingLabel(text: L("печатает…"))
            case .idle, .failed: Text("ИИ-ассистент")
            }
        } else if let chat {
            if let typing = Formatters.typing(store.typing, activity: store.typingActivity, isGroup: chat.kind == .group) {
                TypingLabel(text: typing)
            } else if chat.kind == .group {
                Text(Formatters.members(chat.membersCount))
            } else if chat.kind == .channel {
                Text(Formatters.subscribers(chat.membersCount))
            } else if chat.isBotChat {
                Text("бот")
            } else if chat.isSaved {
                Text("заметки для себя")
            } else if chat.isSystem {
                Text("служебные уведомления")
            } else if chat.online {
                HStack(spacing: 4) {
                    Circle().fill(.green).frame(width: 6, height: 6)
                    Text("в сети")
                }
                .foregroundStyle(.green)
            } else {
                Text(Formatters.presence(online: false, lastSeenAt: chat.lastSeenAt, hidden: chat.lastSeenHidden))
            }
        }
    }

    /// Выезжает снизу, уходит — чуть сжимаясь к полю ввода.
    private var strangerTransition: AnyTransition {
        guard !reduceMotion else { return .opacity }
        return .asymmetric(
            insertion: .move(edge: .bottom).combined(with: .opacity),
            removal: .scale(scale: 0.92, anchor: .bottom).combined(with: .opacity)
        )
    }

    private func dismissStranger() {
        LocalCache.dismissStranger(store.chatId)
        strangerDismissed = true
    }

    private func openInfo() {
        guard let chat else { return }
        if chat.kind == .group {
            app.chatPath.append(.groupInfo(chat.id))
        } else if chat.kind == .channel {
            app.chatPath.append(.channelInfo(chat.id))
        } else if chat.isPersonal || chat.isAssistant {
            app.chatPath.append(.profile(chat.name))
        }
    }

    private func isAssistantReply(_ message: Message) -> Bool {
        store.isAssistant && !message.isOwn
    }

    /// «Ответить заново» — только у последнего ответа и когда Kilin не занят.
    private func canRegenerate(_ message: Message) -> Bool {
        guard isAssistantReply(message), let assistant = store.assistant, !assistant.isBusy else { return false }
        return message.id == store.timeline.last?.id
    }

    /// Живой пузырь Kilin: ответ печатается или уже сохранён, но ещё не в ленте.
    private var showsAssistantLive: Bool {
        guard let assistant = store.assistant else { return false }
        if assistant.isBusy { return true }
        guard let saved = assistant.savedMessageId, !assistant.text.isEmpty else { return false }
        return !store.timeline.contains { $0.id == saved }
    }

    @ViewBuilder
    private var emptyState: some View {
        if store.isAssistant {
            AssistantEmptyState(enabled: assistantConsent) { suggestion in
                store.draft = suggestion
                store.sendText()
            }
        } else if isSystem {
            ContentUnavailableView(
                L("Уведомлений нет"),
                systemImage: "bell",
                description: Text("Здесь появятся входы в аккаунт и другие события безопасности.")
            )
        } else if isChannel {
            ContentUnavailableView(
                L("Постов пока нет"),
                systemImage: "megaphone",
                description: Text(chat?.canPost == true ? L("Опубликуйте первый пост — он появится у подписчиков.") : L("Здесь появятся посты канала."))
            )
        } else if let chat, chat.isBotChat {
            BotEmptyState(name: chat.displayName, info: store.botInfo) {
                store.draft = "/start"
                store.sendText()
            }
        } else if let chat, chat.isSaved {
            ContentUnavailableView(
                L("Избранное"),
                systemImage: "bookmark",
                description: Text("Сохраняйте сюда заметки, ссылки и пересланные сообщения.")
            )
        } else {
            ContentUnavailableView(
                L("Сообщений пока нет"),
                systemImage: "hand.wave",
                description: Text("Напишите первым — например, «Привет!»")
            )
        }
    }

    // MARK: Действия с сообщениями

    private var actions: MessageActions {
        MessageActions(
            reply: { message in
                store.editing = nil
                store.replyTo = message
            },
            react: { emoji, message in Task { await store.toggleReaction(emoji, on: message) } },
            edit: { store.startEditing($0) },
            delete: { deleting = $0 },
            forward: { forwarding = $0 },
            report: { reporting = $0 },
            open: { message in
                // Фото из альбома открывается вместе с соседями — можно листать.
                let album = store.sections.lazy.flatMap(\.rows)
                    .first { $0.album.contains { $0.id == message.id } }?.album
                viewer = MediaSelection(items: album ?? [message], selected: message.id)
            },
            retry: { store.retry($0) },
            discard: { store.discard($0) },
            openProfile: { username in app.chatPath.append(.profile(username)) },
            pin: { message, value in Task { await store.setPinned(message, value) } },
            transcribe: { message in Task { await store.transcribe(message) } },
            regenerate: { _ in Task { await store.regenerateAssistant() } },
            readers: { readersOf = $0 },
            pressButton: { message, button in
                // Ссылка открывается сразу, остальное — нажатие боту и подсказка в ответ.
                if let link = button.link {
                    openURL(link)
                    return
                }
                Task {
                    guard let answer = await store.pressButton(button, on: message),
                          let text = answer.text, !text.isEmpty else { return }
                    if answer.alert { botAlert = text } else { app.notice = text }
                }
            },
            // «/команды» в сообщениях бота нажимаются — только в личной переписке с ботом.
            runCommand: chat?.isBotChat == true ? { store.sendCommand($0) } : nil
        )
    }

    /// К сообщению в ленте: догружаем раннее, если его ещё нет, и прокручиваем.
    private func jump(to messageId: String) async {
        guard await store.ensureLoaded(messageId: messageId) else {
            store.error = L("Сообщение не найдено в истории")
            return
        }
        jumpTarget = messageId
    }
}

struct DayHeader: View {
    var date: Date

    var body: some View {
        Text(Formatters.dayTitle(date))
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            // Заголовок прилипает поверх ленты — подложка чуть прозрачная,
            // пузыри под ней угадываются, но текст читается.
            .background(.regularMaterial, in: .capsule)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Памятка о чате с незнакомцем (App Store 1.2: пожаловаться и заблокировать).
/// Стеклянная карточка над полем ввода — тот же слой, что баннеры «Ответ на…».
private struct StrangerNotice: View {
    @Environment(AppModel.self) private var app
    var chat: ChatSummary
    var onDismiss: () -> Void

    @State private var reporting = false
    @State private var confirmBlock = false
    @State private var appeared = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "hand.raised.circle.fill")
                    .font(.title2)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(.tint)
                    .symbolEffect(.bounce, value: appeared)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 4) {
                    Text(L("%@ пишет вам впервые", chat.displayName))
                        .font(.subheadline)
                    Text(details)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Text("Не переходите по незнакомым ссылкам и никому не сообщайте коды из СМС, пароли и данные карт.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            // В одну строку, а если не влезает (узкий экран, крупный шрифт) —
            // «Понятно» переносится вниз на всю ширину.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    blockButton
                    reportButton
                    Spacer(minLength: 0)
                    okButton(fullWidth: false)
                }
                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        blockButton
                        reportButton
                        Spacer(minLength: 0)
                    }
                    okButton(fullWidth: true)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .accessibilityElement(children: .contain)
        .task { appeared = true }
        .confirmationDialog(L("Заблокировать @%@?", "\(chat.name)"), isPresented: $confirmBlock, titleVisibility: .visible) {
            Button("Заблокировать", role: .destructive) {
                Task { await app.setBlocked(chat.name, true) }
            }
        } message: {
            Text("Пользователь не сможет писать вам и звонить.")
        }
        .sheet(isPresented: $reporting) {
            ReportView(chatId: chat.id, messageId: nil, username: chat.name)
                .environment(app)
                .presentationDetents([.medium])
        }
    }

    private var details: String {
        var text = L("Вы раньше не переписывались, общих групп нет.")
        if let since = chat.memberSince {
            text += " " + L("В Kilin с %@.", Formatters.memberSinceDate(since))
        }
        return text
    }

    private var blockButton: some View {
        Button("Заблокировать") { confirmBlock = true }
            .buttonStyle(NoticeButtonStyle(kind: .destructive))
    }

    private var reportButton: some View {
        Button("Пожаловаться") { reporting = true }
            .buttonStyle(NoticeButtonStyle(kind: .secondary))
    }

    private func okButton(fullWidth: Bool) -> some View {
        Button("Понятно", action: onDismiss)
            .buttonStyle(NoticeButtonStyle(kind: .primary, fullWidth: fullWidth))
    }
}

/// Кнопки памятки: плотные капсулы без стекла (стекло не кладём на стекло)
/// с лёгким «нажатием».
private struct NoticeButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, destructive }

    var kind: Kind
    var fullWidth = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            .fixedSize(horizontal: !fullWidth, vertical: false)
            .padding(.horizontal, 14)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 36)
            .foregroundStyle(foreground)
            .background(background, in: .capsule)
            .contentShape(.capsule)
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.snappy(duration: 0.18), value: configuration.isPressed)
    }

    private var foreground: Color {
        switch kind {
        case .primary: .white
        case .secondary: .primary
        case .destructive: .red
        }
    }

    private var background: AnyShapeStyle {
        switch kind {
        case .primary: AnyShapeStyle(.tint)
        case .secondary: AnyShapeStyle(Color.primary.opacity(0.08))
        case .destructive: AnyShapeStyle(Color.red.opacity(0.12))
        }
    }
}

private struct BlockedComposer: View {
    @Environment(AppModel.self) private var app
    var username: String

    var body: some View {
        HStack {
            Text(L("Вы заблокировали @%@", "\(username)"))
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer()
            Button("Разблокировать") {
                Task { await app.setBlocked(username, false) }
            }
            .buttonStyle(.glass)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
}

/// «Системные уведомления»: вместо поля ввода — одна кнопка звука,
/// как у служебного чата в Telegram. Писать туда нельзя.
private struct SystemNoticeFooter: View {
    var muted: Bool
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Label(
                muted ? L("Включить уведомления") : L("Выключить уведомления"),
                systemImage: muted ? "bell" : "bell.slash"
            )
            .font(.body.weight(.medium))
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .sensoryFeedback(.selection, trigger: muted)
    }
}

/// Заголовок чата в стеклянной капсуле: имя сверху, статус под ним,
/// оба по центру; длинное имя обрезается, капсула не шире 220 pt.
struct ChatTitlePill<Subtitle: View>: View {
    var title: String
    var verified: Bool
    @ViewBuilder var subtitle: Subtitle

    var body: some View {
        VStack(spacing: 1) {
            HStack(spacing: 4) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                if verified { VerifiedBadge() }
            }
            subtitle
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 16)
        .padding(.vertical, 5)
        .frame(minWidth: 120, maxWidth: 220, minHeight: 44)
        .contentShape(.capsule)
        .glassEffect(.regular.interactive(), in: .capsule)
    }
}

/// Затемнение ленты и круглый видоискатель в центре с кольцом оставшегося времени.
private struct VideoNoteRecordingOverlay: View {
    var recorder: VideoNoteRecorder
    var accent: Color
    @State private var shown = false

    var body: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()
            // Слой есть с начала записи: рекордер создаёт его до камеры.
            Group {
                if let layer = recorder.previewLayer {
                    VideoNotePreview(previewLayer: layer)
                }
            }
            .frame(width: 280, height: 280)
            .clipShape(.circle)
            .overlay {
                Circle()
                    .trim(from: 0, to: min(recorder.duration / VideoNoteRecorder.maxDuration, 1))
                    .stroke(accent, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .padding(-6)
            }
            .shadow(color: .black.opacity(0.3), radius: 20, y: 8)
            .scaleEffect(shown ? 1 : 0.4)
            .offset(y: shown ? 0 : 220)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear {
            // Выкатывается от кнопки записи в центр.
            withAnimation(.spring(duration: 0.4, bounce: 0.2)) { shown = true }
        }
    }
}

/// «Кто прочитал» своё сообщение в группе: список участников, дочитавших до него.
private struct ReadersSheet: View {
    var message: Message
    var store: ChatStore

    @Environment(\.dismiss) private var dismiss
    @State private var response: ReadersResponse?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let response {
                    if response.readers.isEmpty {
                        ContentUnavailableView(
                            L("Ещё никто не прочитал"),
                            systemImage: "eye.slash",
                            description: Text("Здесь появятся участники, которые откроют сообщение.")
                        )
                        .listRowBackground(Color.clear)
                    } else {
                        Section {
                            ForEach(response.readers) { reader in
                                HStack(spacing: 12) {
                                    AvatarView(name: reader.displayName, style: reader.style, size: 36)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(reader.displayName)
                                        Text("@\(reader.username)")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        } footer: {
                            if let total = response.total, total > 0 {
                                Text(L("Прочитали %@ из %@", "\(response.readers.count)", "\(total)"))
                            }
                        }
                    }
                } else if let error {
                    ContentUnavailableView("Не удалось загрузить", systemImage: "exclamationmark.triangle", description: Text(error))
                        .listRowBackground(Color.clear)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                }
            }
            .navigationTitle("Кто прочитал")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово") { dismiss() }
                }
            }
            .task { await load() }
            .refreshable { await load() }
        }
    }

    private func load() async {
        do {
            response = try await store.readers(of: message)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
