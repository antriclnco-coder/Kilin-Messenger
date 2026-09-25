import SwiftUI

/// «Настройки → О приложении»: версия и сервер.
struct AboutView: View {
    var body: some View {
        List {
            Section {
                VStack(spacing: 10) {
                    KilinLogo(size: 64)
                    Text("Kilin")
                        .font(.title2.weight(.semibold))
                    Text("Версия \(AppConfig.appVersion)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
            }

            Section {
                LabeledContent("Версия", value: AppConfig.appVersion)
                LabeledContent("Сервер", value: AppConfig.serverURL.host() ?? AppConfig.serverURL.absoluteString)
            }
        }
        .navigationTitle("О приложении")
        .navigationBarTitleDisplayMode(.inline)
    }
}
