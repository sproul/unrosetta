/** Finds application and plug-in bundles, including applications outside /Applications. */
import { basename, dirname, extname, join } from "node:path";
import { classify_architectures, classify_files_together, find_intel_only_components, read_macho_files, type Architecture_Class } from "./architecture.ts";
import { run_command } from "./command_runner.ts";
import { is_inside, list_directory, resolve_real_path } from "./file_system.ts";
import { make_inventory_item } from "./inventory_item.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { layout } from "./layout.ts";
import { read_macho } from "./macho.ts";
import { read_plist_dictionary, type Plist_Value } from "./plist.ts";

const PLUG_IN_EXTENSIONS = new Set([".aaxplugin", ".component", ".plugin", ".prefPane", ".qlgenerator", ".saver", ".service", ".vst", ".vst3"]);
const DEEPEST_SEARCH = 4;

function find_bundles(directory: string, is_bundle: (name: string) => boolean, depth = DEEPEST_SEARCH): string[] {
    return list_directory(directory).filter((entry) => entry.isDirectory()).flatMap((entry) => {
        const path = join(directory, entry.name);
        if (is_bundle(entry.name)) return [path];
        return depth > 0 && extname(entry.name) === "" ? find_bundles(path, is_bundle, depth - 1) : [];
    });
}

function find_applications_with_spotlight(): string[] {
    const { exit_code, stdout } = run_command("/usr/bin/mdfind", ["kMDItemContentType == 'com.apple.application-bundle'"]);
    return exit_code === 0 ? stdout.split("\n").filter((path) => path.endsWith(".app")) : [];
}

/** Bundles nested in another bundle are its components; Homebrew kegs are scanned as formulae. */
function is_independent_application(path: string): boolean {
    const excluded_roots = ["/System", "/Library/Apple", layout.state_directory, join(layout.home, ".Trash"),
        join(layout.intel_homebrew_prefix, "Cellar"), join(layout.native_homebrew_prefix, "Cellar")];
    return !/\.(app|framework|bundle|xpc)\//i.test(path) && !excluded_roots.some((root) => is_inside(path, root));
}

function find_application_paths(): string[] {
    const found = layout.application_roots.flatMap((root) => find_bundles(root, (name) => name.endsWith(".app")));
    const candidates = layout.use_spotlight ? [...found, ...find_applications_with_spotlight()] : found;
    return [...new Set(candidates)].filter(is_independent_application).filter((path) => resolve_real_path(path) === path).sort();
}

function get_text(plist: { [key: string]: Plist_Value } | null, ...keys: string[]): string | null {
    const value = keys.map((key) => plist?.[key]).find((entry) => typeof entry === "string" && entry.trim() !== "");
    return (value as string | undefined) ?? null;
}

/** A script launcher is as native as the binaries beside it: Emacs 26.3 starts Emacs-x86_64-* from Ruby. */
function classify_main_executable(bundle_path: string, executable: string | null): Architecture_Class {
    const directory = join(bundle_path, "Contents/MacOS");
    const main = executable ? read_macho(join(directory, executable)) : null;
    if (main) return classify_architectures(main.architectures);
    const siblings = read_macho_files(directory).filter(({ path }) => dirname(path) === directory);
    if (siblings.some(({ summary }) => summary.architectures.includes("arm64"))) return "native";
    return classify_files_together(siblings.map(({ summary }) => summary));
}

function make_bundle_product_id(bundle_id: string | null, name: string): string {
    const slug = (bundle_id ?? name).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "");
    return `bundle:${slug || "unnamed"}`;
}

function get_bundle_name(path: string, plist: { [key: string]: Plist_Value } | null): string {
    return get_text(plist, "CFBundleDisplayName", "CFBundleName") ?? basename(path, extname(path));
}

function inspect_bundle(path: string, kind: "application" | "plug_in"): Inventory_Item {
    const plist = read_plist_dictionary(join(path, "Contents/Info.plist"));
    const name = get_bundle_name(path, plist);
    const architecture = classify_main_executable(path, get_text(plist, "CFBundleExecutable"));
    const intel_components = architecture === "native" || architecture === "universal" ? find_intel_only_components(path) : [];
    return make_inventory_item({
        kind, path, name, architecture, intel_components,
        product_id: make_bundle_product_id(get_text(plist, "CFBundleIdentifier"), name),
        version: get_text(plist, "CFBundleShortVersionString", "CFBundleVersion"),
        installation_method: kind === "application" ? "app_bundle" : null,
    });
}

export function inspect_application(path: string): Inventory_Item {
    return inspect_bundle(path, "application");
}

/** Reads only property lists until a product matches, so it is much cheaper than a full scan. */
export function find_applications_by_product_id(product_id: string): Inventory_Item[] {
    return find_application_paths().filter((path) => {
        const plist = read_plist_dictionary(join(path, "Contents/Info.plist"));
        return make_bundle_product_id(get_text(plist, "CFBundleIdentifier"), get_bundle_name(path, plist)) === product_id;
    }).map(inspect_application);
}

/** Homebrew leaves Caskroom/token/version/Name.app links that point to the installed application. */
function find_applications_managed_by_casks(homebrew_prefix: string): Set<string> {
    const caskroom = join(homebrew_prefix, "Caskroom");
    const links = list_directory(caskroom)
        .flatMap(({ name }) => list_directory(join(caskroom, name)).map((version) => join(caskroom, name, version.name)))
        .flatMap((directory) => list_directory(directory).filter((entry) => entry.isSymbolicLink()).map(({ name }) => join(directory, name)));
    return new Set(links.map(resolve_real_path).filter((path) => path !== null));
}

export function scan_applications(): Inventory_Item[] {
    const intel_casks = find_applications_managed_by_casks(layout.intel_homebrew_prefix);
    const native_casks = find_applications_managed_by_casks(layout.native_homebrew_prefix);
    return find_application_paths().map(inspect_application).map((item): Inventory_Item => {
        if (intel_casks.has(item.path)) return { ...item, package_manager: "brew", installation_method: "homebrew_cask" };
        return native_casks.has(item.path) ? { ...item, package_manager: "brew" } : item;
    });
}

export function scan_plug_ins(): Inventory_Item[] {
    return layout.plug_in_roots
        .flatMap((root) => find_bundles(root, (name) => PLUG_IN_EXTENSIONS.has(extname(name))))
        .map((path) => inspect_bundle(path, "plug_in"));
}
