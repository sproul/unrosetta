/// The parts of the CLI's JSON output that the app shows. Property names follow the JSON.
import Foundation

struct Native_Counterpart: Decodable { let name: String; let version: String?; let path: String }

struct Inventory_Item: Decodable, Identifiable {
    let instance_id: String
    let name: String
    let version: String?
    let package_manager: String?
    let path: String
    let notes: [String]
    let dependents: [String]
    let native_counterparts: [Native_Counterpart]
    var id: String { instance_id }
}

struct Destination: Decodable { let name: String; let version_expression: String; let disposition: String }
struct Operation: Decodable { let op: String }
struct Authorship: Decodable { let model_id: String }

struct Strategy: Decodable {
    let revision_id: String
    let category: String
    let destinations: [Destination]
    let operations: [Operation]
    let limitations: [String]
    let authorship: Authorship
}

struct Strategy_Stats: Decodable { let successes: Int; let total: Int; let independent_successes: Int }

struct Resolution_Plan: Decodable, Identifiable {
    let item: Inventory_Item
    let strategy: Strategy?
    let maturity: String
    let stats: Strategy_Stats?
    let changes_product: Bool
    let blockers: [String]
    let can_discover: Bool
    var id: String { item.instance_id }
    var can_run: Bool { blockers.isEmpty && !(strategy?.operations.isEmpty ?? true) }
}

struct Quarantine_Entry: Decodable {
    let entry_id: String
    let name: String
    let version: String?
    let original_path: String
    let quarantined_at: String
    let reason: String
}

struct Quarantine_Status: Decodable, Identifiable {
    let entry: Quarantine_Entry
    let problems: [String]
    var id: String { entry.entry_id }
}

struct Observed_Product: Decodable { let name: String; let version: String? }

struct Attempt_Record: Decodable, Identifiable {
    struct Start: Decodable { let attempt_id: String; let source: Observed_Product; let started_at: String }
    struct Completion: Decodable { let outcome: String; let actual_destinations: [Observed_Product] }
    let start: Start
    let completion: Completion?
    let local_message: String?
    var id: String { start.attempt_id }
}

struct Overview: Decodable {
    var plans: [Resolution_Plan] = []
    var unsupported: [Inventory_Item] = []
    var quarantine: [Quarantine_Status] = []
    var attempts: [Attempt_Record] = []
}

func name_with_version(_ name: String, _ version: String?, _ package_manager: String? = nil) -> String {
    "\(name) \(version ?? "(unknown version)")" + (package_manager.map { " (\($0))" } ?? "")
}
