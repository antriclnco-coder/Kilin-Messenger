import SwiftUI

/// Скрытое меню: какой моделью отвечает Kilin. Список — из API нейросети
/// (через сервер, ключа в приложении нет), выбор хранится на сервере.
struct AssistantModelPicker: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    @State private var response: AssistantModelsResponse?
    @State private var error: String?
    @State private var saving: String?
    @State private var query = ""

    private var filtered: [String] {
        guard let models = response?.models else { return [] }
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        return q.isEmpty ? models : models.filter { $0.lowercased().contains(q) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let response {
                    Section {
                        row(title: L("По умолчанию"), detail: response.default, model: nil)
                    }
                    Section(L("Модели API (%@)", "\(response.models.count)")) {
                        ForEach(filtered, id: \.self) { model in
                            row(title: model, detail: nil, model: model)
                        }
                    }
                } else if let error {
                    ContentUnavailableView {
                        Label("Не удалось загрузить", systemImage: "exclamationmark.triangle")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("Повторить") { Task { await load() } }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .searchable(text: $query, prompt: L("Поиск модели"))
            .navigationTitle("Модель Kilin")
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

    private func row(title: String, detail: String?, model: String?) -> some View {
        Button {
            Task { await choose(model) }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(.primary)
                    if let detail {
                        Text(detail).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if saving == (model ?? "") {
                    ProgressView()
                } else if response?.current == model {
                    Image(systemName: "checkmark").foregroundStyle(.tint)
                }
            }
        }
        .disabled(saving != nil)
    }

    private func load() async {
        do {
            response = try await app.api.assistantModels()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func choose(_ model: String?) async {
        saving = model ?? ""
        defer { saving = nil }
        do {
            try await app.api.setAssistantModel(model)
            response?.current = model
        } catch {
            self.error = error.localizedDescription
        }
    }
}
