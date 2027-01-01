import SwiftUI

struct Empty_Message: View {
    let is_shown: Bool
    let text: String
    var body: some View { if is_shown { Text(text).foregroundStyle(.secondary) } }
}

struct Item_Heading: View {
    let name: String
    let version: String?
    var package_manager: String?
    let path: String
    var body: some View {
        Text(name_with_version(name, version, package_manager)).font(.headline)
        Text(path).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
    }
}

struct To_Do_View: View {
    let model: Overview_Model
    @State private var plan_to_confirm: Resolution_Plan?

    private var confirmation_is_shown: Binding<Bool> {
        Binding(get: { plan_to_confirm != nil }, set: { if !$0 { plan_to_confirm = nil } })
    }

    var body: some View {
        List {
            Empty_Message(is_shown: model.overview.plans.isEmpty && !model.is_busy, text: "Nothing on this Mac needs Rosetta.")
            ForEach(model.overview.plans) { plan in
                Plan_Row(plan: plan, is_busy: model.is_busy, resolve: { plan_to_confirm = plan }, discover: { Task { await model.discover(plan.item) } })
            }
        }
        .confirmationDialog("Migrate \(plan_to_confirm?.item.name ?? "")?", isPresented: confirmation_is_shown, presenting: plan_to_confirm) { plan in
            Button("Migrate") { Task { await model.resolve(plan) } }
        } message: { plan in
            Text(describe_consequences(plan))
        }
    }
}

func describe_consequences(_ plan: Resolution_Plan) -> String {
    let substitution = plan.changes_product ? ["This changes which product you use, or removes it from use."] : []
    let limitations = plan.strategy?.limitations ?? []
    return (substitution + limitations + ["The original moves to quarantine, where you can restore it."]).joined(separator: "\n")
}

struct Plan_Row: View {
    let plan: Resolution_Plan
    let is_busy: Bool
    let resolve: () -> Void
    let discover: () -> Void

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 3) {
                Item_Heading(name: plan.item.name, version: plan.item.version, package_manager: plan.item.package_manager, path: plan.item.path)
                ForEach(plan.item.native_counterparts, id: \.path) { Text("Native copy present: \(name_with_version($0.name, $0.version))") }
                if !plan.item.dependents.isEmpty { Text("Needed by \(plan.item.dependents.joined(separator: ", "))") }
                if let strategy = plan.strategy { Strategy_Summary(plan: plan, strategy: strategy) }
                ForEach(plan.blockers, id: \.self) { Text("Blocked: \($0)").foregroundStyle(.orange) }
            }
            Spacer()
            if plan.can_discover {
                Button("Ask Claude Code", action: discover).disabled(is_busy)
            } else if plan.strategy != nil {
                Button("Migrate", action: resolve).disabled(is_busy || !plan.can_run)
            }
        }
        .padding(.vertical, 4)
    }
}

struct Strategy_Summary: View {
    let plan: Resolution_Plan
    let strategy: Strategy

    private var maturity: String {
        switch plan.maturity {
        case "beta": "Beta"
        case "ga": "GA"
        default: "Local, unpublished"
        }
    }

    private var evidence: String {
        guard let stats = plan.stats else { return "" }
        return ", \(stats.successes) of \(stats.total) attempts succeeded on \(stats.independent_successes) installations"
    }

    var body: some View {
        Text("\(strategy.category.replacingOccurrences(of: "_", with: " ").capitalized) (\(maturity)\(evidence))")
        Text("Steps: " + strategy.operations.map { $0.op.replacingOccurrences(of: "_", with: " ") }.joined(separator: ", "))
        ForEach(strategy.destinations, id: \.name) { Text("Ends with \($0.name) \($0.version_expression)") }
        Text("Written by \(strategy.authorship.model_id)").font(.caption).foregroundStyle(.secondary)
    }
}

struct Resolved_View: View {
    let attempts: [Attempt_Record]
    var body: some View {
        List {
            Empty_Message(is_shown: attempts.isEmpty, text: "Completed migrations appear here.")
            ForEach(attempts) { attempt in
                VStack(alignment: .leading) {
                    Text(name_with_version(attempt.start.source.name, attempt.start.source.version)).font(.headline)
                    ForEach(attempt.completion?.actual_destinations ?? [], id: \.name) { Text("Now \(name_with_version($0.name, $0.version))") }
                    Text(attempt.start.started_at).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }
}

struct Quarantine_View: View {
    let model: Overview_Model
    var body: some View {
        List {
            Empty_Message(is_shown: model.overview.quarantine.isEmpty, text: "Quarantined software stays here until you restore it.")
            ForEach(model.overview.quarantine) { status in
                HStack {
                    VStack(alignment: .leading) {
                        Item_Heading(name: status.entry.name, version: status.entry.version, path: status.entry.original_path)
                        Text("\(status.entry.reason), \(status.entry.quarantined_at.prefix(10))")
                        ForEach(status.problems, id: \.self) { Text($0).foregroundStyle(.red) }
                    }
                    Spacer()
                    Button("Restore") { Task { await model.restore(status.entry) } }.disabled(model.is_busy)
                }
            }
        }
    }
}

struct Unsupported_View: View {
    let items: [Inventory_Item]
    var body: some View {
        List {
            Empty_Message(is_shown: items.isEmpty, text: "No unsupported software was found.")
            ForEach(items) { item in
                VStack(alignment: .leading) {
                    Item_Heading(name: item.name, version: item.version, package_manager: item.package_manager, path: item.path)
                    ForEach(item.notes, id: \.self) { Text($0) }
                }
            }
        }
    }
}
