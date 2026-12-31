import { basename, join } from "node:path";
import { classify_architectures } from "./architecture.ts";
import { list_directory, resolve_real_path } from "./file_system.ts";
import { make_inventory_item } from "./inventory_item.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { list_launchd_jobs } from "./launchd.ts";
import { layout } from "./layout.ts";
import { read_macho } from "./macho.ts";

function make_slug(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9+._-]+/g, "-").replace(/^[^a-z0-9]+/, "") || "unnamed";
}

type Tool_Location = { path: string; version: string | null };

/** Running an unknown binary to ask for its version is not safe, so most versions stay unknown. */
function inspect_command_line_tool({ path, version }: Tool_Location): Inventory_Item | null {
    const summary = read_macho(path);
    if (!summary) return null;
    const architecture = classify_architectures(summary.architectures);
    const item = make_inventory_item({
        kind: "command_line_tool", name: basename(path), path, version, architecture,
        product_id: `cli:${make_slug(basename(path))}`, installation_method: "standalone_cli",
    });
    if (architecture !== "intel" || summary.has_code_signature) return item;
    return { ...item, status: "unsupported", notes: ["Unsigned, so probably compiled locally. Rebuild it for arm64 from its source."] };
}

function list_tools(directory: string, version: string | null): Tool_Location[] {
    return list_directory(directory).map(({ name }) => resolve_real_path(join(directory, name)))
        .filter((path) => path !== null).map((path) => ({ path, version }));
}

function list_version_managed_tools(): Tool_Location[] {
    return layout.version_manager_roots.flatMap((root) => list_directory(root).filter((entry) => entry.isDirectory())
        .flatMap(({ name }) => list_tools(join(root, name, "bin"), name)));
}

export function scan_command_line_tools(): Inventory_Item[] {
    const locations = [...layout.command_line_roots.flatMap((root) => list_tools(root, null)), ...list_version_managed_tools()];
    return [...new Map(locations.map((location) => [location.path, location])).values()]
        .map(inspect_command_line_tool).filter((item) => item !== null);
}

export function scan_services(): Inventory_Item[] {
    return list_launchd_jobs().flatMap(({ label, plist_path, program }) => {
        const summary = program ? read_macho(program) : null;
        if (!summary) return [];
        return [make_inventory_item({
            kind: "service", name: label, path: program!, version: null, product_id: `cli:${make_slug(label)}`,
            architecture: classify_architectures(summary.architectures), notes: [`Started by ${plist_path}.`],
        })];
    });
}
