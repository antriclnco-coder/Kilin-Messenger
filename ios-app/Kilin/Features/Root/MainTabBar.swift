import SwiftUI

/// Нижняя панель: один компактный стеклянный пузырь по центру —
/// «Контакты · Звонки · Чаты» и аватарка (профиль и настройки).
/// Своя, а не системная: системный таб-бар всегда во всю ширину.
/// Ставится на корневые экраны вкладок (`mainTabBar()`), поэтому при
/// переходе в чат уезжает вместе с экраном.
struct MainTabBar: View {
    @Environment(AppModel.self) private var app
    @Namespace private var selection
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 58
    /// Ширина одной вкладки: пузырь не тянется во всю ширину экрана.
    @ScaledMetric(relativeTo: .body) private var itemWidth: CGFloat = 70

    var body: some View {
        VStack(spacing: 8) {
            if app.calls.isInCall && !app.calls.isScreenPresented {
                ActiveCallBar()
                    .padding(.horizontal, 16)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            HStack(spacing: 0) {
                item(.contacts, title: "Контакты", systemImage: "person.crop.circle")
                item(.calls, title: "Звонки", systemImage: "phone", badge: missedCalls)
                item(.chats, title: "Чаты", systemImage: "bubble.left.and.bubble.right", badge: app.chatList.totalUnread)
                profileItem
            }
            .padding(4)
            .frame(height: height)
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 2)
        .animation(.snappy, value: app.calls.isInCall)
    }

    // MARK: Кнопки

    private func item(_ tab: MainTab, title: String, systemImage: String, badge: Int = 0) -> some View {
        let selected = app.selectedTab == tab
        return Button { select(tab) } label: {
            VStack(spacing: 2) {
                Image(systemName: systemImage)
                    .font(.system(size: 19, weight: .medium))
                    .symbolVariant(selected ? .fill : .none)
                    .frame(height: 24)
                    .overlay(alignment: .topTrailing) {
                        if badge > 0 { TabBadge(count: badge).offset(x: 12, y: -6) }
                    }
                Text(title)
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
            .frame(maxWidth: itemWidth)
            .frame(maxHeight: .infinity)
            .background {
                if selected {
                    Capsule()
                        .fill(Color.primary.opacity(0.08))
                        .matchedGeometryEffect(id: "selection", in: selection)
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(badge > 0 ? "\(badge) новых" : "")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Аватарка вместо значка: профиль и настройки.
    private var profileItem: some View {
        let selected = app.selectedTab == .profile
        return Button { select(.profile) } label: {
            VStack(spacing: 2) {
                AvatarView(
                    name: app.me?.displayName ?? app.myUsername,
                    style: app.me?.style ?? .empty,
                    size: 26
                )
                .overlay {
                    Circle().strokeBorder(.tint, lineWidth: selected ? 2 : 0)
                }
                Text("Профиль")
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
            }
            .frame(maxWidth: itemWidth)
            .frame(maxHeight: .infinity)
            .background {
                if selected {
                    Capsule()
                        .fill(Color.primary.opacity(0.08))
                        .matchedGeometryEffect(id: "selection", in: selection)
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Профиль и настройки")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: Действия

    /// Повторное нажатие на «Чаты» возвращает к списку, как в Telegram.
    private func select(_ tab: MainTab) {
        if app.selectedTab == tab {
            if tab == .chats { app.chatPath = [] }
            return
        }
        withAnimation(.snappy) { app.selectedTab = tab }
    }

    /// Пропущенные за последние сутки — счётчик на «Звонках».
    private var missedCalls: Int {
        let dayAgo = Date().addingTimeInterval(-86_400)
        return app.calls.history.records.prefix(20).filter { $0.missed && $0.date > dayAgo }.count
    }
}

extension View {
    /// Нижняя панель вкладок под корневым экраном вкладки.
    func mainTabBar(hidden: Bool = false) -> some View {
        safeAreaInset(edge: .bottom) {
            if !hidden {
                MainTabBar()
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }
}
