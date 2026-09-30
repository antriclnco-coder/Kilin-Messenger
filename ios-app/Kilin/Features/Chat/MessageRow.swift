import SwiftUI
import UIKit

struct MessageActions {
    var reply: (Message) -> Void
    var react: (String, Message) -> Void
    var edit: (Message) -> Void
    var delete: (Message) -> Void
    var forward: (Message) -> Void
    var report: (Message) -> Void
    var open: (Message) -> Void
    var retry: (Message) -> Void
    var discard: (Message) -> Void
    var openProfile: (String) -> Void
    var pin: (Message, Bool) -> Void
    var transcribe: (Message) -> Void
    /// Kilin: ответить заново вместо этого ответа.
    var regenerate: (Message) -> Void
    /// Группа: кто прочитал своё сообщение.
    var readers: (Message) -> Void = { _ in }
    /// Нажата кнопка под сообщением бота.
    var pressButton: (Message, MessageButton) -> Void = { _, _ in }
    /// Нажата «/команда» в тексте сообщения (чат с ботом). nil — команды не ссылки.
    var runCommand: ((String) -> Void)?
}

/// Что человек может делать с постами канала (по своим правам): в канале
/// все посты — от имени канала, поэтому «свои» и «чужие» решают права.
struct ChannelPostRights: Hashable {
    var post = false
    var edit = false
    var delete = false
    /// Автор канала не запретил пересылку постов.
    var forward = true

    init(_ channel: ChannelBrief) {
        post = channel.rights.post
        edit = channel.rights.edit
        delete = channel.rights.delete
        forward = !channel.protectedContent
    }

    /// Свой пост правит и удаляет тот, кто ещё может публиковать; чужой — с правами.
    func canEdit(_ message: Message) -> Bool { edit || (message.isOwn && post) }
    func canDelete(_ message: Message) -> Bool { delete || (message.isOwn && post) }
}

/// Сообщение в ленте: пузырь (контент, без стекла), реакции, свайп «ответить».
///
/// `Equatable` без `actions`: замыкания пересоздаются при каждой перерисовке
/// чата, а строка должна обновляться, только когда изменилось её сообщение.
struct MessageRow: View, Equatable {
    var message: Message
    var isGroup: Bool
    var isFirstInRun: Bool
    var isLastInRun: Bool
    var theme: ChatTheme
    var isPinned = false
    var isTranscribing = false
    /// Подсветка после перехода к сообщению (поиск, закреп, цитата).
    var isHighlighted = false
    /// Альбом: все его фото/видео, `message` — первое (с подписью). Пусто — обычное сообщение.
    var album: [Message] = []
    /// Ответ Kilin в чате с ним: шире пузырь, можно удалить и переспросить.
    var isAssistantReply = false
    /// Последний ответ Kilin — доступно «Ответить заново».
    var canRegenerate = false
    /// «Системные уведомления»: ответить нельзя, пожаловаться не на кого — только удалить.
    var isNotice = false
    /// Пост канала: не «своё» и не «чужое», а посты канала — меню по правам.
    var channel: ChannelPostRights?
    var actions: MessageActions

    static func == (lhs: MessageRow, rhs: MessageRow) -> Bool {
        lhs.message == rhs.message
            && lhs.album == rhs.album
            && lhs.isGroup == rhs.isGroup
            && lhs.isFirstInRun == rhs.isFirstInRun
            && lhs.isLastInRun == rhs.isLastInRun
            && lhs.theme == rhs.theme
            && lhs.isPinned == rhs.isPinned
            && lhs.isTranscribing == rhs.isTranscribing
            && lhs.isHighlighted == rhs.isHighlighted
            && lhs.isAssistantReply == rhs.isAssistantReply
            && lhs.canRegenerate == rhs.canRegenerate
            && lhs.isNotice == rhs.isNotice
            && lhs.channel == rhs.channel
    }

    @State private var dragOffset: CGFloat = 0
    @State private var replyTriggered = false
    @State private var heartBurst = 0

    /// В канале все посты стоят слева, как чужие, — даже если пост написал сам админ.
    private var own: Bool { message.isOwn && channel == nil }
    private var showAvatar: Bool { isGroup && !own }
    /// Имя отправителя над пузырём; у ботов — с пометкой «бот».
    private var senderTitle: String {
        let name = message.sender == KilinAssistant.username ? KilinAssistant.displayName : message.sender
        return message.senderIsBot == true ? L("%@ · бот", "\(name)") : name
    }

    /// Порог свайпа, после которого отпускание — «ответить».
    private static let replyThreshold: CGFloat = 56

    var body: some View {
        HStack(alignment: .bubbleBottom, spacing: 6) {
            if own { Spacer(minLength: 52) }

            if showAvatar {
                Group {
                    if isLastInRun {
                        Button {
                            actions.openProfile(message.sender)
                        } label: {
                            AvatarView(name: message.sender, style: message.senderStyle, size: 30, assistant: KilinAssistant.isKilin(message.sender))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L("Профиль %@", "\(message.sender)"))
                    } else {
                        Color.clear
                    }
                }
                .frame(width: 30, height: 30)
            }

            BubbleColumn(trailing: own, spacing: 4) {
                bubble
                    .overlay {
                        if isHighlighted {
                            bubbleShape
                                .stroke(theme.accentColor, lineWidth: 2.5)
                                .padding(-3)
                                .transition(.opacity)
                                .allowsHitTesting(false)
                        }
                    }
                    // Рамка загорается быстро, гаснет медленно — как вспышка, а не мигание.
                    .animation(isHighlighted ? .easeOut(duration: 0.22) : .easeInOut(duration: 0.7), value: isHighlighted)
                    // Аватар в группе — вровень с низом пузыря, а не реакций под ним.
                    .alignmentGuide(.bubbleBottom) { $0[.bottom] }
                    .contextMenu { menu }
                    .onTapGesture(count: 2) {
                        guard !message.isPending else { return }
                        heartBurst += 1
                        ChatTips.doubleTapUsed()
                        actions.react("❤️", message)
                    }
                    .sensoryFeedback(.impact(weight: .light), trigger: heartBurst)

                // У пузырей реакции внутри, у крупных эмодзи и кружков пузыря нет.
                if isJumboEmoji || isRoundVideo, !message.reactions.isEmpty {
                    ReactionsRow(reactions: message.reactions, style: .standalone(tint: theme.accentColor)) { emoji in
                        actions.react(emoji, message)
                    }
                    .padding(.horizontal, 2)
                    .transition(.scale(scale: 0.6, anchor: own ? .topTrailing : .topLeading).combined(with: .opacity))
                }

                // Клавиатура бота — по ширине пузыря (`BubbleColumn`), как в Telegram.
                if let buttons = message.buttons, !message.isPending {
                    BotButtons(rows: buttons, tint: theme.accentColor) { button in
                        actions.pressButton(message, button)
                    }
                    .padding(.top, 2)
                    .layoutValue(key: MatchesBubbleWidthKey.self, value: true)
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: own ? .topTrailing : .topLeading)))
                }

                if let failed = failedMessage, case .failed(let reason) = failed.delivery {
                    HStack(spacing: 10) {
                        Text(reason).font(.caption2).foregroundStyle(.red).lineLimit(1)
                        Button("Повторить") { actions.retry(failed) }.font(.caption2.weight(.semibold))
                        Button("Удалить", role: .destructive) { actions.discard(failed) }.font(.caption2)
                    }
                    .padding(.horizontal, 4)
                }
            }
            // На iPad и в альбомной ориентации пузырь не растягивается на всю ширину.
            // Ответам Kilin — больше места: в них бывают код и таблицы.
            .frame(maxWidth: isAssistantReply ? 640 : 520, alignment: own ? .trailing : .leading)

            if !own { Spacer(minLength: isAssistantReply ? 16 : 52) }
        }
        .padding(.top, isFirstInRun ? 8 : 2)
        .offset(x: dragOffset)
        .background(alignment: .trailing) {
            if dragOffset < -1 {
                // Значок растёт и проявляется вместе с движением пальца, а не
                // выскакивает на пороге; на пороге — «щелчок» пружиной.
                let progress = min(1, Double(-dragOffset) / Self.replyThreshold)
                Image(systemName: "arrowshape.turn.up.left.circle.fill")
                    .font(.title2)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(replyTriggered ? theme.accentColor : .secondary)
                    .scaleEffect((0.5 + 0.4 * progress) * (replyTriggered ? 1.2 : 1))
                    .opacity(progress * progress)
                    .padding(.trailing, 6)
                    .animation(ChatMotion.swipeIcon, value: replyTriggered)
                    .accessibilityHidden(true)
            }
        }
        .environment(\.onCommandTap, actions.runCommand)
        .gesture(SwipeToReplyGesture(isEnabled: !message.isPending && !isNotice && (channel?.post ?? true), onChange: swipeChanged, onEnd: swipeEnded))
        .sensoryFeedback(.impact(weight: .medium), trigger: replyTriggered) { _, new in new }
    }

    // MARK: Пузырь

    private var bubbleShape: UnevenRoundedRectangle {
        Self.bubbleShape(own: own, first: isFirstInRun, last: isLastInRun, radius: theme.bubbleRadius)
    }

    /// Скругления как в «Сообщениях»: у серии внутренние углы со стороны
    /// автора поджаты, у последнего пузыря — «хвостик» внизу.
    /// `radius` — большой радиус из темы; малые углы серии масштабируются вместе с ним.
    static func bubbleShape(own: Bool, first: Bool, last: Bool, radius: Double = ChatTheme.defaultRadius, inset: CGFloat = 0) -> UnevenRoundedRectangle {
        let big = CGFloat(radius), small = big / 3, tail = max(2, big * 2 / 9)
        func r(_ value: CGFloat) -> CGFloat { max(2, value - inset) }
        return UnevenRoundedRectangle(
            topLeadingRadius: r(!own && !first ? small : big),
            bottomLeadingRadius: r(own ? big : (last ? tail : small)),
            bottomTrailingRadius: r(own ? (last ? tail : small) : big),
            topTrailingRadius: r(own && !first ? small : big),
            style: .continuous
        )
    }

    private var bubbleFill: AnyShapeStyle { own ? theme.outgoingFill : theme.incomingFill }

    /// Состояние отправки для часиков и галочек: у альбома — по всем фото.
    private var displayDelivery: DeliveryState {
        guard !album.isEmpty else { return message.delivery }
        if let failed = failedMessage { return failed.delivery }
        return album.contains { $0.delivery == .sending } ? .sending : .sent
    }

    private var displayRead: Bool { album.last?.read ?? message.read }

    /// Не ушедшее сообщение («Повторить» / «Удалить»): у альбома — первое такое фото.
    private var failedMessage: Message? {
        (album.isEmpty ? [message] : album).first { item in
            if case .failed = item.delivery { true } else { false }
        }
    }

    private var foreground: Color { own ? theme.outgoingText : theme.incomingText }

    /// Фото или видео без подписи, ответа и пересылки — картинка на весь
    /// пузырь, время поверх неё.
    private var isMediaOnly: Bool {
        guard let kind = message.attachment?.kind, kind == .image || kind == .video else { return false }
        return message.text.isEmpty && message.reply == nil && message.forwardedFrom == nil
            && !(isGroup && !own && isFirstInRun)
    }

    /// Видеосообщение без подписи — кружок без пузыря, как в Telegram.
    private var isRoundVideo: Bool {
        album.isEmpty && message.attachment?.isRound == true && message.text.isEmpty
    }

    /// 1–3 эмодзи без ничего — крупно и без пузыря.
    private var isJumboEmoji: Bool {
        message.attachment == nil && message.reply == nil && message.forwardedFrom == nil
            && Emoji.isJumbo(message.text)
    }

    /// Короткий однострочный текст — время можно поставить в ту же строку.
    private var textCanShareLine: Bool {
        !message.text.contains("\n") && !message.text.contains("```")
    }

    @ViewBuilder
    private var bubble: some View {
        Group {
            if !album.isEmpty {
                albumBubble
            } else if isJumboEmoji {
                jumboEmoji
            } else if isRoundVideo {
                roundVideo
            } else if isMediaOnly {
                mediaBubble
            } else {
                textBubble
            }
        }
        .opacity(displayDelivery == .sending ? 0.7 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityText)
        // Свайп VoiceOver не повторить — «Ответить» доступно действием.
        .accessibilityAction(named: L("Ответить")) { if !isNotice && (channel?.post ?? true) { actions.reply(message) } }
        // Реакции внутри пузыря слиты с ним в один элемент — нажимаются действиями.
        .accessibilityActions {
            ForEach(message.reactions, id: \.emoji) { reaction in
                Button(reaction.mine ? L("Убрать реакцию %@", "\(reaction.emoji)") : L("Реакция %@", "\(reaction.emoji)")) {
                    actions.react(reaction.emoji, message)
                }
            }
        }
    }

    private var textBubble: some View {
        BubbleLayout {
            if isGroup && !own && isFirstInRun {
                Text(senderTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.fallbackColor(for: message.sender))
                    .lineLimit(1)
            }

            if let from = message.forwardedFrom {
                Label(L("Переслано от @%@", "\(from)"), systemImage: "arrowshape.turn.up.right")
                    .font(.caption)
                    .foregroundStyle(foreground.opacity(0.75))
                    .lineLimit(1)
            }

            if let reply = message.reply {
                ReplyQuote(reply: reply, foreground: foreground, bar: theme.onBubble(own: own))
                    .layoutValue(key: BubblePartKey.self, value: .fill)
            }

            if let attachment = message.attachment {
                if attachment.kind == .image || attachment.kind == .video {
                    // Фото с подписью — почти до краёв пузыря (зазор 3 pt,
                    // как у фото без подписи), подпись под ним.
                    AttachmentContent(message: message, kind: attachment.kind, own: own, theme: theme, clipShape: captionMediaShape) {
                        actions.open(message)
                    }
                    .padding(.horizontal, -9)
                    .padding(.top, mediaLeads ? -4 : 0)
                    .padding(.bottom, 2)
                } else {
                    AttachmentContent(message: message, kind: attachment.kind, own: own, theme: theme) {
                        actions.open(message)
                    }
                }
                if attachment.kind == .audio {
                    TranscriptView(
                        transcript: message.transcript,
                        isWorking: isTranscribing,
                        canRequest: !message.isPending,
                        foreground: foreground
                    ) {
                        actions.transcribe(message)
                    }
                }
            }

            if !message.text.isEmpty {
                MarkdownText(text: message.text, foreground: foreground, linkTint: theme.onBubble(own: own))
                    .layoutValue(key: BubblePartKey.self, value: textCanShareLine ? .inlineText : .content)
            }

            // Время встаёт в строку с реакциями, если хватает места.
            if !message.reactions.isEmpty {
                ReactionsRow(reactions: message.reactions, style: .inBubble(color: theme.onBubble(own: own))) { emoji in
                    actions.react(emoji, message)
                }
                .padding(.top, 2)
                .layoutValue(key: BubblePartKey.self, value: .inlineText)
            }

            footer(tint: foreground.opacity(0.7))
                .layoutValue(key: BubblePartKey.self, value: .footer)
        }
        .padding(.horizontal, 12)
        .padding(.top, 7)
        .padding(.bottom, 6)
        .background(bubbleShape.fill(bubbleFill))
        .contentShape(bubbleShape)
        .contentShape(.contextMenuPreview, bubbleShape)
    }

    /// Фото с подписью стоит первым в пузыре (нет имени, пересылки, ответа):
    /// тогда его верхние углы повторяют углы пузыря.
    private var mediaLeads: Bool {
        !(isGroup && !own && isFirstInRun) && message.forwardedFrom == nil && message.reply == nil
    }

    private var captionMediaShape: AnyShape {
        guard mediaLeads else { return AnyShape(RoundedRectangle(cornerRadius: 10, style: .continuous)) }
        let outer = Self.bubbleShape(own: own, first: isFirstInRun, last: isLastInRun, radius: theme.bubbleRadius, inset: 3)
        return AnyShape(UnevenRoundedRectangle(
            topLeadingRadius: outer.cornerRadii.topLeading,
            bottomLeadingRadius: 8,
            bottomTrailingRadius: 8,
            topTrailingRadius: outer.cornerRadii.topTrailing,
            style: .continuous
        ))
    }

    private var mediaBubble: some View {
        VStack(alignment: .leading, spacing: 0) {
            AttachmentContent(
                message: message,
                kind: message.attachment?.kind ?? .image,
                own: own,
                theme: theme,
                clipShape: mediaOnlyShape
            ) {
                actions.open(message)
            }
            .overlay(alignment: .bottomTrailing) {
                footer(tint: .white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(.black.opacity(0.4), in: .capsule)
                    .padding(7)
                    .allowsHitTesting(false)
            }

            if !message.reactions.isEmpty {
                ReactionsRow(reactions: message.reactions, style: .inBubble(color: theme.onBubble(own: own))) { emoji in
                    actions.react(emoji, message)
                }
                .padding(.horizontal, 5)
                .padding(.top, 5)
                .padding(.bottom, 3)
            }
        }
        .padding(3)
        .background(bubbleShape.fill(bubbleFill))
        .contentShape(bubbleShape)
        .contentShape(.contextMenuPreview, bubbleShape)
    }

    /// Фото без подписи повторяет форму пузыря; если под ним реакции —
    /// нижние углы скромнее.
    private var mediaOnlyShape: AnyShape {
        let outer = Self.bubbleShape(own: own, first: isFirstInRun, last: isLastInRun, radius: theme.bubbleRadius, inset: 3)
        guard !message.reactions.isEmpty else { return AnyShape(outer) }
        return AnyShape(UnevenRoundedRectangle(
            topLeadingRadius: outer.cornerRadii.topLeading,
            bottomLeadingRadius: 8,
            bottomTrailingRadius: 8,
            topTrailingRadius: outer.cornerRadii.topTrailing,
            style: .continuous
        ))
    }

    /// Альбом: сетка фото/видео почти до краёв пузыря, подпись — под ней.
    private var albumBubble: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isGroup && !own && isFirstInRun {
                Text(senderTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.fallbackColor(for: message.sender))
                    .lineLimit(1)
                    .padding(.horizontal, 9)
                    .padding(.top, 4)
                    .padding(.bottom, 4)
            }
            if let reply = message.reply {
                ReplyQuote(reply: reply, foreground: foreground, bar: theme.onBubble(own: own))
                    .frame(width: AlbumGrid.width - 18, alignment: .leading)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
            }

            AlbumGrid(items: album, clipShape: albumShape) { actions.open($0) }
                .overlay(alignment: .bottomTrailing) {
                    if message.text.isEmpty {
                        footer(tint: .white)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(.black.opacity(0.4), in: .capsule)
                            .padding(7)
                            .allowsHitTesting(false)
                    }
                }

            if !message.text.isEmpty {
                VStack(alignment: .trailing, spacing: 2) {
                    MarkdownText(text: message.text, foreground: foreground, linkTint: theme.onBubble(own: own))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    footer(tint: foreground.opacity(0.7))
                }
                .padding(.horizontal, 9)
                .padding(.top, 5)
                .padding(.bottom, 3)
                .frame(width: AlbumGrid.width)
            }

            if !message.reactions.isEmpty {
                ReactionsRow(reactions: message.reactions, style: .inBubble(color: theme.onBubble(own: own))) { emoji in
                    actions.react(emoji, message)
                }
                .padding(.horizontal, 5)
                .padding(.top, 5)
                .padding(.bottom, 3)
            }
        }
        .padding(3)
        .background(bubbleShape.fill(bubbleFill))
        .contentShape(bubbleShape)
        .contentShape(.contextMenuPreview, bubbleShape)
    }

    /// Углы сетки альбома повторяют пузырь там, где она у его края.
    private var albumShape: AnyShape {
        let outer = Self.bubbleShape(own: own, first: isFirstInRun, last: isLastInRun, radius: theme.bubbleRadius, inset: 3)
        let atTop = !(isGroup && !own && isFirstInRun) && message.reply == nil
        let atBottom = message.text.isEmpty && message.reactions.isEmpty
        return AnyShape(UnevenRoundedRectangle(
            topLeadingRadius: atTop ? outer.cornerRadii.topLeading : 8,
            bottomLeadingRadius: atBottom ? outer.cornerRadii.bottomLeading : 8,
            bottomTrailingRadius: atBottom ? outer.cornerRadii.bottomTrailing : 8,
            topTrailingRadius: atTop ? outer.cornerRadii.topTrailing : 8,
            style: .continuous
        ))
    }

    /// Кружок: имя, пересылка и ответ — маленькой плашкой над ним, время — на нём.
    private var roundVideo: some View {
        let hasPlaque = (isGroup && !own && isFirstInRun) || message.forwardedFrom != nil || message.reply != nil
        return VStack(alignment: own ? .trailing : .leading, spacing: 4) {
            if hasPlaque {
                VStack(alignment: .leading, spacing: 3) {
                    if isGroup && !own && isFirstInRun {
                        Text(senderTitle)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Palette.fallbackColor(for: message.sender))
                            .lineLimit(1)
                    }
                    if let from = message.forwardedFrom {
                        Label(L("Переслано от @%@", "\(from)"), systemImage: "arrowshape.turn.up.right")
                            .font(.caption)
                            .foregroundStyle(foreground.opacity(0.75))
                            .lineLimit(1)
                    }
                    if let reply = message.reply {
                        ReplyQuote(reply: reply, foreground: foreground, bar: theme.onBubble(own: own))
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: RoundVideoView.diameter, alignment: .leading)
                .background(bubbleFill, in: .rect(cornerRadius: 14, style: .continuous))
            }
            RoundVideoView(message: message, theme: theme)
                .overlay(alignment: .bottomTrailing) {
                    footer(tint: .white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(.black.opacity(0.4), in: .capsule)
                        .padding(.trailing, 18)
                        .padding(.bottom, 14)
                        .allowsHitTesting(false)
                }
        }
        .contentShape(.rect(cornerRadius: 14))
        .contentShape(.contextMenuPreview, hasPlaque ? AnyShape(RoundedRectangle(cornerRadius: 14, style: .continuous)) : AnyShape(Circle()))
    }

    private var jumboEmoji: some View {
        VStack(alignment: own ? .trailing : .leading, spacing: 2) {
            if isGroup && !own && isFirstInRun {
                Text(senderTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.fallbackColor(for: message.sender))
                    .lineLimit(1)
            }
            Text(message.text.trimmingCharacters(in: .whitespacesAndNewlines))
                .font(.system(size: 48))
            footer(tint: .secondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Color(.systemGray5), in: .capsule)
        }
        .padding(.horizontal, 2)
        .contentShape(.rect(cornerRadius: 12))
        .contentShape(.contextMenuPreview, .rect(cornerRadius: 12))
    }

    private func footer(tint: Color) -> some View {
        HStack(spacing: 3) {
            // Пост канала: просмотры и подпись автора, если она включена.
            if channel != nil {
                if let views = message.views {
                    Image(systemName: "eye")
                    Text(Self.compact(views))
                    Text("·")
                }
                if let signature = message.signature {
                    Text(signature)
                    Text("·")
                }
            }
            if message.edited {
                Text("изм.")
            }
            Text(Formatters.time(message.date))
            if own {
                switch displayDelivery {
                case .sending:
                    Image(systemName: "clock")
                case .failed:
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
                case .sent:
                    ReadTicks(read: displayRead)
                }
            }
        }
        .font(.caption2.monospacedDigit())
        .foregroundStyle(tint)
        .fixedSize()
    }

    /// 1200 → «1,2K», 3 400 000 → «3,4M»: счётчик просмотров короткий.
    static func compact(_ count: Int) -> String {
        switch count {
        case ..<1_000: return "\(count)"
        case ..<1_000_000: return String(format: "%.1fK", Double(count) / 1_000).replacingOccurrences(of: ".0K", with: "K").replacingOccurrences(of: ".", with: ",")
        default: return String(format: "%.1fM", Double(count) / 1_000_000).replacingOccurrences(of: ".0M", with: "M").replacingOccurrences(of: ".", with: ",")
        }
    }

    private var accessibilityText: String {
        var parts: [String] = []
        parts.append(own ? L("Вы") : message.sender)
        if channel != nil, let views = message.views { parts.append(L("просмотров: %@", "\(views)")) }
        if let from = message.forwardedFrom { parts.append(L("переслано от %@", "\(from)")) }
        if album.count > 1 {
            parts.append(L("альбом, %@ фото и видео", "\(album.count)"))
        } else if let attachment = message.attachment {
            parts.append(attachment.label)
        }
        if !message.text.isEmpty { parts.append(message.text) }
        parts.append(Formatters.time(message.date))
        if message.edited { parts.append(L("изменено")) }
        if let transcript = message.transcript { parts.append(L("текст: %@", "\(transcript)")) }
        if !message.reactions.isEmpty {
            parts.append(L("реакции: ") + message.reactions.map { "\($0.emoji) \($0.count)" }.joined(separator: ", "))
        }
        if isPinned { parts.append(L("закреплено")) }
        if own {
            switch displayDelivery {
            case .sending: parts.append(L("отправляется"))
            case .failed: parts.append(L("не отправлено"))
            case .sent: parts.append(displayRead ? L("прочитано") : L("доставлено"))
            }
        }
        return parts.joined(separator: ", ")
    }

    // MARK: Меню

    @ViewBuilder
    private var menu: some View {
        if message.isPending {
            if case .failed = message.delivery {
                Button("Повторить", systemImage: "arrow.clockwise") { actions.retry(message) }
            }
            Button("Удалить", systemImage: "trash", role: .destructive) { actions.discard(message) }
        } else {
            ControlGroup {
                ForEach(Palette.reactions.prefix(4), id: \.self) { emoji in
                    Button(emoji) { reactAfterMenu(emoji) }
                }
            }
            .controlGroupStyle(.compactMenu)
            Menu("Другие реакции", systemImage: "face.smiling") {
                ForEach(Palette.reactions.dropFirst(4), id: \.self) { emoji in
                    Button(emoji) { reactAfterMenu(emoji) }
                }
            }
            Divider()
            if !isNotice && (channel?.post ?? true) {
                Button("Ответить", systemImage: "arrowshape.turn.up.left") {
                    ChatTips.messageMenuUsed()
                    actions.reply(message)
                }
            }
            if !message.text.isEmpty {
                Button("Копировать", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = message.text
                }
            }
            if channel?.forward ?? true {
                Button("Переслать", systemImage: "arrowshape.turn.up.right") {
                    ChatTips.messageMenuUsed()
                    actions.forward(message)
                }
            }
            // В канале закрепляют админы с правом «править», в остальных чатах — по прежним правилам.
            if channel?.edit ?? true {
                Button(isPinned ? L("Открепить") : L("Закрепить"), systemImage: isPinned ? "pin.slash" : "pin") {
                    actions.pin(message, !isPinned)
                }
            }
            if message.attachment?.kind == .audio, message.transcript == nil {
                Button("Расшифровать", systemImage: "text.quote") { actions.transcribe(message) }
            }
            if own && isGroup {
                Button("Кто прочитал", systemImage: "eye") { actions.readers(message) }
            }
            if let channel {
                if channel.canEdit(message), !message.text.isEmpty || (message.attachment != nil && !isRoundVideo) {
                    Button("Изменить", systemImage: "pencil") { actions.edit(message) }
                }
                if channel.canDelete(message) {
                    Button(album.isEmpty ? L("Удалить") : L("Удалить альбом"), systemImage: "trash", role: .destructive) {
                        actions.delete(message)
                    }
                }
                Button("Пожаловаться на пост", systemImage: "exclamationmark.bubble", role: .destructive) { actions.report(message) }
            } else if own {
                if !message.text.isEmpty || (message.attachment != nil && !isRoundVideo) {
                    Button("Изменить", systemImage: "pencil") { actions.edit(message) }
                }
                Button(album.isEmpty ? L("Удалить") : L("Удалить альбом"), systemImage: "trash", role: .destructive) {
                    actions.delete(message)
                }
            } else if isNotice {
                Button("Удалить", systemImage: "trash", role: .destructive) { actions.delete(message) }
            } else if isAssistantReply {
                if canRegenerate {
                    Button("Ответить заново", systemImage: "arrow.clockwise") { actions.regenerate(message) }
                }
                Button("Удалить", systemImage: "trash", role: .destructive) { actions.delete(message) }
                Button("Пожаловаться на ответ", systemImage: "exclamationmark.bubble", role: .destructive) { actions.report(message) }
            } else {
                Button("Пожаловаться", systemImage: "exclamationmark.bubble", role: .destructive) { actions.report(message) }
            }
        }
    }

    /// Реакция из контекстного меню — когда превью меню вернулось на место.
    /// Сразу пузырь менял размер прямо под улетающим превью: оно промахивалось
    /// мимо пузыря и с рывком «доезжало» до него.
    private func reactAfterMenu(_ emoji: String) {
        ChatTips.messageMenuUsed()
        let message = message, react = actions.react
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(Self.menuDismissDelay))
            react(emoji, message)
        }
    }

    /// Сколько длится закрытие контекстного меню.
    private static let menuDismissDelay = 400

    // MARK: Свайп влево — ответить

    private func swipeChanged(_ translation: CGFloat) {
        // Дальше порога тянется всё туже и упирается в потолок — как резинка, без излома.
        let pull = -translation
        dragOffset = -ChatMotion.rubberBand(pull: pull, threshold: Self.replyThreshold, limit: 28)
        let reached = pull >= Self.replyThreshold
        if reached != replyTriggered { replyTriggered = reached }
    }

    private func swipeEnded(_ translation: CGFloat) {
        if replyTriggered {
            ChatTips.swipeReplyUsed()
            actions.reply(message)
        }
        replyTriggered = false
        withAnimation(ChatMotion.swipeRelease) { dragOffset = 0 }
    }
}

extension VerticalAlignment {
    /// Низ пузыря в строке ленты (без реакций и строки ошибки под ним).
    private enum BubbleBottom: AlignmentID {
        static func defaultValue(in context: ViewDimensions) -> CGFloat { context[.bottom] }
    }

    static let bubbleBottom = VerticalAlignment(BubbleBottom.self)
}

// MARK: - Колонка пузыря

/// Признак части колонки, которая должна быть той же ширины, что и пузырь.
struct MatchesBubbleWidthKey: LayoutValueKey {
    static let defaultValue = false
}

/// Пузырь и то, что под ним. Первый элемент — пузырь, он занимает сколько ему нужно;
/// помеченные `MatchesBubbleWidthKey` (клавиатура бота) растягиваются на его ширину,
/// остальные (реакции, ошибка отправки) остаются своего размера. Прижимается вправо
/// у своих сообщений, влево — у чужих. Низ пузыря остаётся опорой `bubbleBottom`:
/// аватар стоит вровень с пузырём, а не с клавиатурой под ним.
struct BubbleColumn: Layout {
    var trailing: Bool
    var spacing: CGFloat = 4

    /// Клавиатура не уже этого, даже под коротким «Привет».
    private static let minMatchedWidth: CGFloat = 200

    private func sizes(_ proposal: ProposedViewSize, _ subviews: Subviews) -> [CGSize] {
        guard let first = subviews.first else { return [] }
        let bubble = first.sizeThatFits(proposal)
        let matched = max(bubble.width, Self.minMatchedWidth)
        let limit = proposal.width.map { min(matched, $0) } ?? matched
        return subviews.enumerated().map { index, subview in
            if index == 0 { return bubble }
            if subview[MatchesBubbleWidthKey.self] {
                return subview.sizeThatFits(ProposedViewSize(width: limit, height: nil))
            }
            return subview.sizeThatFits(proposal)
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = sizes(proposal, subviews)
        let width = sizes.map(\.width).max() ?? 0
        let height = sizes.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, sizes.count - 1))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let sizes = sizes(proposal, subviews)
        var y = bounds.minY
        for (subview, size) in zip(subviews, sizes) {
            let x = trailing ? bounds.maxX - size.width : bounds.minX
            subview.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(size))
            y += size.height + spacing
        }
    }

    func explicitAlignment(
        of guide: VerticalAlignment,
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGFloat? {
        guard guide == .bubbleBottom, let first = subviews.first else { return nil }
        let size = first.sizeThatFits(proposal)
        return bounds.minY + first.dimensions(in: ProposedViewSize(size))[guide]
    }
}

// MARK: - Раскладка пузыря

/// Роль части пузыря в раскладке: обычный блок, текст, рядом с которым
/// может встать время, блок во всю ширину пузыря (цитата ответа), время.
enum BubblePart { case content, inlineText, fill, footer }

struct BubblePartKey: LayoutValueKey {
    static let defaultValue = BubblePart.content
}

/// Пузырь по размеру содержимого: ширина — по самой длинной строке, а не
/// на весь экран. Время (последний элемент, `.footer`) встаёт справа в одну
/// строку с коротким текстом, а если не помещается — отдельной строкой.
/// Части `.fill` (цитата ответа) растягиваются на итоговую ширину пузыря.
struct BubbleLayout: Layout {
    var spacing: CGFloat = 5
    var inlineGap: CGFloat = 10

    private struct Plan {
        var size: CGSize
        var frames: [CGRect]
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        plan(proposal, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let plan = plan(proposal, subviews)
        for (subview, frame) in zip(subviews, plan.frames) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                anchor: .topLeading,
                proposal: ProposedViewSize(frame.size)
            )
        }
    }

    private func plan(_ proposal: ProposedViewSize, _ subviews: Subviews) -> Plan {
        guard let footer = subviews.last, footer[BubblePartKey.self] == .footer else {
            // Без времени — обычная колонка по левому краю.
            var frames: [CGRect] = []
            var y: CGFloat = 0, width: CGFloat = 0
            for subview in subviews {
                let size = subview.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
                if !frames.isEmpty { y += spacing }
                frames.append(CGRect(x: 0, y: y, width: size.width, height: size.height))
                y += size.height
                width = max(width, size.width)
            }
            return Plan(size: CGSize(width: width, height: y), frames: frames)
        }

        let limit = proposal.width.map { max($0, 0) } ?? .infinity
        let fit = ProposedViewSize(width: limit.isFinite ? limit : nil, height: nil)
        let body = subviews.dropLast()
        var sizes = body.map { subview -> CGSize in
            guard subview[BubblePartKey.self] == .fill else { return subview.sizeThatFits(fit) }
            // Растягиваемая часть не должна сама раздувать пузырь до края:
            // меряем по собственной ширине, не шире доступной.
            let ideal = subview.sizeThatFits(.unspecified)
            let width = min(ideal.width, limit)
            return subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
        }
        let footerSize = footer.sizeThatFits(.unspecified)

        // Время в строку с текстом, если текст однострочный и место есть.
        var inline = false
        if let last = body.last, last[BubblePartKey.self] == .inlineText {
            let ideal = last.sizeThatFits(.unspecified)
            if ideal.width + inlineGap + footerSize.width <= limit {
                inline = true
                sizes[sizes.count - 1] = ideal
            }
        }

        var frames: [CGRect] = []
        var y: CGFloat = 0
        var width = footerSize.width
        for size in sizes {
            if !frames.isEmpty { y += spacing }
            frames.append(CGRect(x: 0, y: y, width: size.width, height: size.height))
            y += size.height
            width = max(width, size.width)
        }

        let footerFrame: CGRect
        if inline, let text = frames.last {
            width = max(width, text.width + inlineGap + footerSize.width)
            let rowHeight = max(text.height, footerSize.height)
            footerFrame = CGRect(
                x: width - footerSize.width,
                y: text.minY + rowHeight - footerSize.height,
                width: footerSize.width,
                height: footerSize.height
            )
            y = text.minY + rowHeight
        } else {
            if !frames.isEmpty { y += 2 }
            footerFrame = CGRect(x: width - footerSize.width, y: y, width: footerSize.width, height: footerSize.height)
            y += footerSize.height
        }
        // Высота не меняется: ширина растягиваемой части либо её собственная
        // (≤ ширины пузыря, текст не переносится иначе), либо уже вся доступная.
        for (index, subview) in body.enumerated() where subview[BubblePartKey.self] == .fill {
            frames[index].size.width = min(width, limit)
        }
        frames.append(footerFrame)
        return Plan(size: CGSize(width: min(width, limit), height: y), frames: frames)
    }
}

struct ReplyQuote: View {
    var reply: ReplyPreview
    /// Цвет текста пузыря и полоски цитаты — из темы.
    var foreground: Color
    var bar: Color

    var body: some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 2)
                .fill(bar)
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text(reply.sender == KilinAssistant.username ? KilinAssistant.displayName : reply.sender)
                    .font(.caption.weight(.semibold))
                HStack(spacing: 4) {
                    if let kind = reply.attachment { Image(systemName: kind.symbol) }
                    Text(reply.text.isEmpty ? (reply.attachment?.label ?? "") : (KilinAssistant.isKilin(reply.sender) ? MarkdownText.plain(reply.text) : reply.text))
                        .lineLimit(2)
                }
                .font(.caption)
                .opacity(0.8)
            }
        }
        .foregroundStyle(foreground)
        .padding(.vertical, 5)
        .padding(.leading, 6)
        .padding(.trailing, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(bar.opacity(0.14), in: .rect(cornerRadius: 8))
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Реакции-«таблетки». Внутри пузыря (как в Telegram) они берут цвет
/// текста пузыря, поэтому подходят к любой теме; под крупными эмодзи —
/// отдельные таблетки на фоне ленты.
struct ReactionsRow: View {
    enum Style {
        /// Внутри пузыря: `color` — цвет текста пузыря.
        case inBubble(color: Color)
        /// Отдельно, без пузыря: `tint` — акцент темы.
        case standalone(tint: Color)
    }

    var reactions: [ReactionSummary]
    var style: Style
    var onTap: (String) -> Void

    var body: some View {
        ReactionFlow(spacing: 4) {
            ForEach(reactions, id: \.emoji) { reaction in
                Button {
                    onTap(reaction.emoji)
                } label: {
                    chip(reaction)
                }
                .buttonStyle(ReactionButtonStyle())
                .accessibilityLabel("\(reaction.emoji), \(reaction.count)")
                .accessibilityAddTraits(reaction.mine ? .isSelected : [])
                .transition(.scale(scale: 0.4).combined(with: .opacity))
            }
        }
        // Своей анимации у таблеток нет: они едут в той же, что и пузырь
        // (`ChatStore.toggleReaction`). Отдельная пружина с отскоком
        // выносила их за края пузыря, пока тот менял размер.
    }

    private func chip(_ reaction: ReactionSummary) -> some View {
        HStack(spacing: 4) {
            Text(reaction.emoji)
                .font(.subheadline)
            if reaction.count > 1 {
                Text("\(reaction.count)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .contentTransition(.numericText(value: Double(reaction.count)))
            }
        }
        .foregroundStyle(textColor)
        .padding(.leading, 7)
        .padding(.trailing, reaction.count > 1 ? 8 : 7)
        .frame(minHeight: 26)
        .background(fill(mine: reaction.mine), in: .capsule)
        .overlay(Capsule().strokeBorder(stroke(mine: reaction.mine), lineWidth: 1))
    }

    private var textColor: Color {
        switch style {
        case .inBubble(let color): color
        case .standalone: .primary
        }
    }

    private func fill(mine: Bool) -> Color {
        switch style {
        case .inBubble(let color): color.opacity(mine ? 0.26 : 0.12)
        case .standalone(let tint): mine ? tint.opacity(0.2) : Color(.secondarySystemBackground)
        }
    }

    private func stroke(mine: Bool) -> Color {
        guard mine else { return .clear }
        switch style {
        case .inBubble(let color): return color.opacity(0.55)
        case .standalone(let tint): return tint
        }
    }
}

/// Нажатие на реакцию — лёгкое «вдавливание».
private struct ReactionButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.88 : 1)
            .animation(.snappy(duration: 0.18), value: configuration.isPressed)
    }
}

/// Таблетки в строку с переносом. Без ограничения ширины — одна строка:
/// по этой ширине `BubbleLayout` решает, встанет ли время рядом.
struct ReactionFlow: Layout {
    var spacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(maxWidth: proposal.width ?? .infinity, subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let origins = arrange(maxWidth: bounds.width, subviews).origins
        for (subview, origin) in zip(subviews, origins) {
            subview.place(at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: .unspecified)
        }
    }

    private func arrange(maxWidth: CGFloat, _ subviews: Subviews) -> (size: CGSize, origins: [CGPoint]) {
        var origins: [CGPoint] = []
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, width: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > maxWidth + 0.5 {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            origins.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            width = max(width, x - spacing)
        }
        return (CGSize(width: width, height: y + rowHeight), origins)
    }
}

// MARK: - Вложения в пузыре

struct AttachmentContent: View {
    var message: Message
    var kind: AttachmentKind
    var own: Bool
    var theme: ChatTheme
    var clipShape = AnyShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    var onOpen: () -> Void

    @State private var image: UIImage?
    @State private var failed = false

    init(message: Message, kind: AttachmentKind, own: Bool, theme: ChatTheme,
         clipShape: AnyShape = AnyShape(RoundedRectangle(cornerRadius: 12, style: .continuous)),
         onOpen: @escaping () -> Void) {
        self.message = message
        self.kind = kind
        self.own = own
        self.theme = theme
        self.clipShape = clipShape
        self.onOpen = onOpen
        // Фото из памяти — сразу, в первом же кадре: без мигания при прокрутке.
        _image = State(initialValue: kind == .audio ? nil : MediaStore.shared.cachedImage(for: message))
    }

    var body: some View {
        switch kind {
        case .audio:
            VoiceMessageView(message: message, own: own, theme: theme)
        case .image, .video:
            Button(action: onOpen) {
                // Рамка задаётся пропорцией, а картинка заполняет её: очень
                // узкие и очень широкие фото не превращаются в полоску,
                // а после загрузки пузырь не «прыгает» (пропорция запомнена).
                Rectangle()
                    .fill(Color(.tertiarySystemFill))
                    .aspectRatio(aspect, contentMode: .fit)
                    .frame(maxWidth: 260, maxHeight: 330)
                    .overlay {
                        if let image {
                            Image(uiImage: image)
                                .resizable()
                                .scaledToFill()
                                .transition(.opacity)
                        } else if failed {
                            Image(systemName: "photo.badge.exclamationmark")
                                .font(.title2)
                                .foregroundStyle(.secondary)
                        } else {
                            ProgressView()
                        }
                    }
                    .overlay {
                        if kind == .video {
                            Image(systemName: "play.fill")
                                .font(.title2)
                                .foregroundStyle(.white)
                                .frame(width: 52, height: 52)
                                .glassEffect(.clear.interactive(), in: .circle)
                        }
                    }
                    .clipShape(clipShape)
                    .animation(.easeOut(duration: 0.2), value: image == nil)
                    // Рамка меняется только если пропорция изменилась заметно —
                    // тогда плавно, а не скачком.
                    .animation(.smooth(duration: 0.25), value: aspect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(kind == .video ? L("Видео, открыть") : L("Фото, открыть"))
            .task(id: message.id) { await load() }
        }
    }

    /// Пропорция рамки: размер с сервера, затем запомненная, затем у загруженной
    /// картинки — в разумных пределах. Размер с сервера известен до загрузки,
    /// поэтому пузырь не меняет высоту, и лента не прыгает.
    private var aspect: CGFloat {
        let raw = message.attachment?.aspectRatio
            ?? MediaAspect.cached(message.id)
            ?? image.map { $0.size.width / max($0.size.height, 1) }
            ?? 1
        return min(max(raw, 0.62), 1.8)
    }

    private func load() async {
        // Своё фото после подтверждения сервером получило новый id — картинка
        // уже на экране, перекладываем её в кэш под новым id.
        if let image {
            MediaStore.shared.remember(image, for: message)
            MediaAspect.remember(image.size, for: message.id)
            return
        }
        var loaded: UIImage?
        if kind == .image {
            if let local = message.localAttachmentURL {
                // Уменьшение — в фоне: в главном потоке оно подтормаживало ленту при отправке.
                loaded = await Task.detached(priority: .userInitiated) {
                    MediaStore.downsample(url: local, maxPixel: 1200)
                }.value
                if let loaded { MediaStore.shared.remember(loaded, for: message) }
            } else {
                loaded = await MediaStore.shared.image(for: message)
            }
        } else {
            loaded = await MediaStore.shared.videoPoster(for: message)
        }
        guard !Task.isCancelled else { return }
        image = loaded
        failed = loaded == nil
        if let loaded { MediaAspect.remember(loaded.size, for: message.id) }
    }
}

/// Пропорции уже показанных фото и видео: при повторном появлении строки
/// (и после перезапуска — хранятся на диске) рамка сразу нужного размера,
/// и лента не дёргается. Для старых сообщений, у которых сервер не знает размер.
@MainActor
enum MediaAspect {
    private static let key = "kilin.mediaAspects"
    private static let limit = 2000
    private static var aspects: [String: Double] =
        (UserDefaults.standard.dictionary(forKey: key) as? [String: Double]) ?? [:]
    private static var saveTask: Task<Void, Never>?

    static func cached(_ id: String) -> CGFloat? { aspects[id].map { CGFloat($0) } }

    static func remember(_ size: CGSize, for id: String) {
        guard size.width > 0, size.height > 0 else { return }
        let ratio = Double(size.width / size.height)
        if let old = aspects[id], abs(old - ratio) < 0.01 { return }
        if aspects.count >= limit { aspects.removeAll(keepingCapacity: true) }
        aspects[id] = ratio
        scheduleSave()
    }

    /// Запись на диск — пачкой, а не на каждое фото.
    private static func scheduleSave() {
        guard saveTask == nil else { return }
        saveTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            UserDefaults.standard.set(aspects, forKey: key)
            saveTask = nil
        }
    }
}

// MARK: - Расшифровка голосового

/// Под голосовым: текст расшифровки или кнопка «Расшифровать».
struct TranscriptView: View {
    var transcript: String?
    var isWorking: Bool
    var canRequest: Bool
    var foreground: Color
    var onRequest: () -> Void

    @State private var expanded = true

    var body: some View {
        if let transcript {
            VStack(alignment: .leading, spacing: 2) {
                Button {
                    withAnimation(.snappy) { expanded.toggle() }
                } label: {
                    Label(expanded ? L("Текст голосового") : L("Показать текст"), systemImage: "text.quote")
                        .font(.caption)
                        .foregroundStyle(foreground.opacity(0.75))
                }
                .buttonStyle(.plain)
                if expanded {
                    Text(transcript)
                        .font(.callout)
                        .foregroundStyle(foreground)
                        .fixedSize(horizontal: false, vertical: true)
                        .transition(.opacity)
                }
            }
            .frame(maxWidth: 240, alignment: .leading)
        } else if isWorking {
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini).tint(foreground)
                Text("Расшифровываем…")
            }
            .font(.caption)
            .foregroundStyle(foreground.opacity(0.75))
        } else if canRequest {
            Button(action: onRequest) {
                Label("Расшифровать", systemImage: "text.quote")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(foreground.opacity(0.85))
            }
            .buttonStyle(.plain)
            .accessibilityHint("Превратить голосовое в текст на iPhone")
        }
    }
}
