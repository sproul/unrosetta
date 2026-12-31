import SwiftUI

@main
struct Unrosetta_App: App {
    var body: some Scene {
        WindowGroup("Unrosetta") { Main_View().frame(minWidth: 760, minHeight: 480) }
    }
}

struct Main_View: View {
    @State private var model = Overview_Model()

    private var failure_is_shown: Binding<Bool> {
        Binding(get: { model.failure != nil }, set: { if !$0 { model.failure = nil } })
    }

    var body: some View {
        TabView {
            To_Do_View(model: model).tabItem { Text("To do (\(model.overview.plans.count))") }
            Resolved_View(attempts: model.resolved).tabItem { Text("Resolved (\(model.resolved.count))") }
            Quarantine_View(model: model).tabItem { Text("Quarantine (\(model.overview.quarantine.count))") }
            Unsupported_View(items: model.overview.unsupported).tabItem { Text("Unsupported (\(model.overview.unsupported.count))") }
        }
        .padding()
        .toolbar {
            if let activity = model.activity {
                ProgressView().controlSize(.small)
                Text(activity)
            }
            Button("Scan and Resolve") { Task { await model.scan() } }.disabled(model.is_busy)
        }
        .alert("Not completed", isPresented: failure_is_shown) { Button("OK") {} } message: { Text(model.failure ?? "") }
        .task { await model.scan() }
    }
}
