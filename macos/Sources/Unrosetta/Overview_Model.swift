import Observation

@MainActor @Observable
final class Overview_Model {
    private(set) var overview = Overview()
    private(set) var activity: String?
    var failure: String?

    var is_busy: Bool { activity != nil }
    var resolved: [Attempt_Record] { overview.attempts.filter { $0.completion?.outcome == "success" } }

    private func perform(_ description: String, _ action: () async throws -> Void) async {
        guard !is_busy else { return }
        activity = description
        defer { activity = nil }
        do { try await action() } catch { failure = error.localizedDescription }
    }

    /// Every action ends with a new scan, so the lists show what is on disk rather than what was expected.
    private func run_then_rescan(_ description: String, _ arguments: [String]) async {
        await perform(description) {
            _ = try await Command_Line_Client.run(arguments)
            overview = try await Command_Line_Client.load_overview()
        }
    }

    func scan() async {
        await perform("Scanning this Mac") { overview = try await Command_Line_Client.load_overview() }
    }

    func discover(_ item: Inventory_Item) async {
        await run_then_rescan("Asking Claude Code about \(item.name)", ["discover", item.instance_id])
    }

    func resolve(_ plan: Resolution_Plan) async {
        guard let strategy = plan.strategy else { return }
        await run_then_rescan("Migrating \(plan.item.name)", ["resolve", plan.item.instance_id, "--approve", strategy.revision_id, "--json"])
        let latest = overview.attempts.last { $0.start.source.name == plan.item.name }
        if let message = latest?.local_message { failure = message }
    }

    func restore(_ entry: Quarantine_Entry) async {
        await run_then_rescan("Restoring \(entry.name)", ["restore", entry.entry_id])
    }
}
