import { is_inside, resolve_real_path } from "./file_system.ts";
import type { Inventory_Item, Native_Counterpart } from "./inventory_types.ts";
import { layout } from "./layout.ts";
import { scan_applications, scan_plug_ins } from "./scan_bundles.ts";
import { scan_command_line_tools, scan_services } from "./scan_command_line_tools.ts";
import { scan_homebrew_formulae } from "./scan_homebrew.ts";

export type { Inventory_Item } from "./inventory_types.ts";

/** Tools and services that ship inside an application or a formula are part of it, not separate items. */
function drop_items_owned_by_others(items: Inventory_Item[], owners: Inventory_Item[]): Inventory_Item[] {
    const owner_paths = [...owners.map(({ path }) => path), layout.state_directory];
    return items.filter(({ path }) => {
        const real_path = resolve_real_path(path) ?? path;
        return !owner_paths.some((owner_path) => is_inside(real_path, owner_path));
    });
}

function is_native(item: Inventory_Item): boolean {
    return item.architecture === "native" || item.architecture === "universal";
}

function attach_native_counterparts(items: Inventory_Item[]): Inventory_Item[] {
    const native_by_product = Map.groupBy(items.filter(is_native), ({ product_id }) => product_id);
    return items.map((item) => {
        if (item.status !== "to_do") return item;
        const native_counterparts = (native_by_product.get(item.product_id) ?? [])
            .map(({ product_id, name, version, path }): Native_Counterpart => ({ product_id, name, version, path }));
        return { ...item, native_counterparts };
    });
}

/** Read-only and unprivileged. Quarantined copies are absent because they are no longer where software lives. */
export function scan_inventory(): Inventory_Item[] {
    const owners = [...scan_applications(), ...scan_plug_ins(), ...scan_homebrew_formulae()];
    const services = drop_items_owned_by_others(scan_services(), owners);
    const tools = drop_items_owned_by_others(scan_command_line_tools(), [...owners, ...services]);
    return attach_native_counterparts([...owners, ...services, ...tools]);
}
