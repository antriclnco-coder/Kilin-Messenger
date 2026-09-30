import SwiftUI

@main
struct KilinApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase

    private let app = AppModel.shared

    init() {
        ChatTips.configure()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .modifier(LanguageFallback())
                .environment(app)
                .environment(ThemeStore.shared)
                .task { await app.bootstrap() }
                .onOpenURL { app.handleDeepLink($0) }
                .onContinueUserActivity("INStartCallIntent") { app.handleCallIntent($0) }
        }
        .onChange(of: scenePhase) { _, newPhase in
            app.scenePhaseChanged(newPhase)
        }
    }
}

extension AppModel {
    /// Один экземпляр на процесс: им пользуются и SwiftUI, и AppDelegate
    /// (push и VoIP-push приходят ещё до появления окна).
    static let shared = AppModel()
}
