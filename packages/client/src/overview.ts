import { list_attempts, type Attempt_Record } from "./attempt_log.ts";
import { load_trusted_catalog } from "./catalog_cache.ts";
import { scan_inventory, type Inventory_Item } from "./inventory.ts";
import { find_quarantine_problems, list_quarantine_entries, type Quarantine_Entry } from "./quarantine.ts";
import { make_plan_builder, type Resolution_Plan } from "./resolver.ts";

export type Quarantine_Status = { entry: Quarantine_Entry; problems: string[] };
/** Everything the GUI shows, gathered in one scan. */
export type Overview = { plans: Resolution_Plan[]; unsupported: Inventory_Item[]; quarantine: Quarantine_Status[]; attempts: Attempt_Record[] };

export function make_plans(items: Inventory_Item[]): Resolution_Plan[] {
    return items.filter(({ status }) => status === "to_do").map(make_plan_builder(load_trusted_catalog()));
}

export function check_quarantine(): Quarantine_Status[] {
    return list_quarantine_entries().filter(({ state }) => state === "quarantined").map((entry) => ({ entry, problems: find_quarantine_problems(entry) }));
}

export function make_overview(): Overview {
    const items = scan_inventory();
    return { plans: make_plans(items), unsupported: items.filter(({ status }) => status === "unsupported"), quarantine: check_quarantine(), attempts: list_attempts() };
}
