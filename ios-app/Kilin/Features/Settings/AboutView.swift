import SwiftUI

/// «Настройки → О приложении»: версия.
struct AboutView: View {
    /// Пять нажатий на версию — скрытое меню выбора модели Kilin.
    @State private var versionTaps = 0
    @State private var showsModels = false

    var body: some View {
        List {
            Section {
                VStack(spacing: 10) {
                    KilinLogo(size: 64)
                    Text("Kilin")
                        .font(.title2.weight(.semibold))
                    Text(L("Версия %@", "\(AppConfig.appVersion)"))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
            }

            Section {
                LabeledContent("Версия", value: AppConfig.appVersion)
                    .contentShape(.rect)
                    .onTapGesture {
                        versionTaps += 1
                        if versionTaps >= 5 {
                            versionTaps = 0
                            showsModels = true
                        }
                    }
                    .sensoryFeedback(.impact(weight: .light), trigger: versionTaps) { _, new in new > 0 }
            }
        }
        .sheet(isPresented: $showsModels) {
            AssistantModelPicker()
                .presentationDetents([.medium, .large])
        }
        .navigationTitle("О приложении")
        .navigationBarTitleDisplayMode(.inline)
    }
}
