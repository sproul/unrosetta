/** Plain text output of the command line. */
import type { Attempt_Record } from "./attempt_log.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import type { Overview, Quarantine_Status } from "./overview.ts";
import type { Resolution_Plan } from "./resolver.ts";

const MATURITY_NAMES = { beta: "Beta", ga: "GA", local: "local, unpublished" };

function name_with_version({ name, version, package_manager }: { name: string; version: string | null; package_manager?: string | null }): string {
    return `${name} ${version ?? "(unknown version)"}${package_manager ? ` (${package_manager})` : ""}`;
}

export function describe_item(item: Inventory_Item): string {
    const details = [
        ...item.notes,
        ...(item.native_counterparts.length > 0 ? [`Native copy present: ${item.native_counterparts.map(({ version }) => version ?? "unknown").join(", ")}.`] : []),
        ...(item.dependents.length > 0 ? [`Needed by ${item.dependents.join(", ")}.`] : []),
        ...(item.intel_components.length > 0 ? [`${item.intel_components.length} Intel-only parts inside.`] : []),
    ];
    return [`${item.instance_id}  ${item.status.padEnd(11)} ${name_with_version(item)}  ${item.path}`, ...details.map((detail) => `              ${detail}`)].join("\n");
}

function describe_evidence({ stats, maturity }: Resolution_Plan): string {
    const evidence = stats ? `, ${stats.successes} of ${stats.total} attempts succeeded, ${stats.independent_successes} independent installations` : "";
    return MATURITY_NAMES[maturity] + evidence;
}

export function describe_plan(plan: Resolution_Plan): string {
    const heading = `${plan.item.instance_id}  ${name_with_version(plan.item)}  ${plan.item.path}`;
    if (!plan.strategy) {
        return `${heading}\n    No known strategy. ${plan.can_discover ? `Run: unrosetta discover ${plan.item.instance_id}` : "It cannot be migrated automatically yet."}`;
    }
    const { category, destinations, operations, limitations, authorship } = plan.strategy;
    const lines = [
        `Proposal: ${category.replaceAll("_", " ")} (${describe_evidence(plan)}; by ${authorship.model_id})`,
        `Steps: ${operations.map(({ op }) => op.replaceAll("_", " ")).join(", ") || "none"}`,
        ...destinations.map(({ name, version_expression, disposition }) => `Ends with: ${name} ${version_expression} (${disposition})`),
        ...(plan.changes_product ? ["This changes which product you use, or removes it from use."] : []),
        ...limitations.map((limitation) => `Note: ${limitation}`),
        ...plan.blockers.map((blocker) => `Blocked: ${blocker}`),
    ];
    return [heading, ...lines.map((line) => `    ${line}`)].join("\n");
}

export function describe_attempt({ start, completion, local_message, completion_report }: Attempt_Record): string {
    const destinations = completion?.actual_destinations.map((destination) => name_with_version(destination)).join(", ") || "no native destination";
    return `${start.attempt_id}  ${name_with_version(start.source)} -> ${destinations}: ${completion?.outcome ?? "unfinished"}`
        + `${local_message ? ` (${local_message})` : ""} [report ${completion_report}]`;
}

export function describe_quarantine({ entry, problems }: Quarantine_Status): string {
    const state = problems.length === 0 ? "verified inactive" : `PROBLEM: ${problems.join("; ")}`;
    return `${entry.entry_id}  ${name_with_version(entry)}  from ${entry.original_path}, ${entry.quarantined_at.slice(0, 10)}, ${entry.reason}, ${state}`;
}

export function describe_overview({ plans, unsupported, quarantine, attempts }: Overview): string {
    const sections: [string, string[]][] = [
        ["To do", plans.map(describe_plan)], ["Unsupported", unsupported.map(describe_item)],
        ["Quarantine", quarantine.map(describe_quarantine)], ["Attempts", attempts.map(describe_attempt)],
    ];
    return sections.map(([title, lines]) => `${title} (${lines.length})\n${lines.join("\n")}`).join("\n\n");
}
