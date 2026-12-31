/** Reads Homebrew's on-disk records directly, so that an inventory never has to run an Intel brew. */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { compare_versions, parse_version } from "@unrosetta/core";
import { classify_files_together, read_macho_files } from "./architecture.ts";
import { list_directory, read_json_file } from "./file_system.ts";
import { make_inventory_item } from "./inventory_item.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { layout } from "./layout.ts";

type Install_Receipt = { installed_on_request?: boolean; runtime_dependencies?: { full_name: string }[] | null; source?: { tap?: string | null } };

function find_newest_version(formula_directory: string): string | null {
    const versions = list_directory(formula_directory).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map(({ name }) => name);
    return versions.sort((a, b) => compare_versions(parse_version(a), parse_version(b)) ?? a.localeCompare(b)).at(-1) ?? null;
}

function read_receipt(keg: string): Install_Receipt {
    const path = join(keg, "INSTALL_RECEIPT.json");
    return existsSync(path) ? read_json_file<Install_Receipt>(path) : {};
}

function describe_receipt(receipt: Install_Receipt): string[] {
    const tap = receipt.source?.tap;
    return [
        ...(receipt.installed_on_request === false ? ["Installed only as a dependency of other formulae."] : []),
        ...(tap && tap !== "homebrew/core" ? [`Comes from the third-party tap ${tap}.`] : []),
    ];
}

export function inspect_formula(formula_directory: string): Inventory_Item | null {
    const version = find_newest_version(formula_directory);
    if (version === null) return null;
    const name = basename(formula_directory);
    const receipt = read_receipt(join(formula_directory, version));
    return make_inventory_item({
        kind: "homebrew_formula", name, version, path: formula_directory, product_id: `brew:formula/${name.toLowerCase()}`,
        architecture: classify_files_together(read_macho_files(join(formula_directory, version)).map(({ summary }) => summary)),
        installation_method: "homebrew_formula",
        dependencies: (receipt.runtime_dependencies ?? []).map(({ full_name }) => basename(full_name)),
        notes: describe_receipt(receipt),
    });
}

function scan_formulae(prefix: string): Inventory_Item[] {
    const cellar = join(prefix, "Cellar");
    const items = list_directory(cellar).filter((entry) => entry.isDirectory())
        .map(({ name }) => inspect_formula(join(cellar, name))).filter((item) => item !== null);
    return items.map((item) => ({
        ...item, dependents: items.filter(({ dependencies }) => dependencies.includes(item.name)).map(({ name }) => name),
    }));
}

export function scan_homebrew_formulae(): Inventory_Item[] {
    return [layout.intel_homebrew_prefix, layout.native_homebrew_prefix].flatMap(scan_formulae);
}
