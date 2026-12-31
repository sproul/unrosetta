/** Safety checks that hold for every strategy, whether or not it declares them. All of them are read-only. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { check_sealed_strategy, find_inapplicability_reasons, type Failure_Classification, type Sealed_Strategy } from "@unrosetta/core";
import { get_macos_version } from "./attempt_log.ts";
import { find_native_destination } from "./destinations.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { layout } from "./layout.ts";
import { find_references } from "./references.ts";
import { software_is_running } from "./running_software.ts";
import { inspect_application } from "./scan_bundles.ts";
import { inspect_formula } from "./scan_homebrew.ts";

export type Blocker = { classification: Failure_Classification; message: string };

function make_blockers(classification: Failure_Classification, messages: string[]): Blocker[] {
    return messages.map((message) => ({ classification, message }));
}

function find_applicability_problems(item: Inventory_Item, strategy: Sealed_Strategy): string[] {
    if (item.installation_method === null) return ["this kind of software has no supported installation method"];
    return find_inapplicability_reasons(strategy, { ...item, installation_method: item.installation_method, macos_version: get_macos_version() });
}

/** The inventory may be minutes old, so the software is looked at again. */
function find_source_changes(item: Inventory_Item): string[] {
    if (!existsSync(item.path)) return [`${item.path} no longer exists`];
    const current = item.kind === "application" ? inspect_application(item.path) : item.kind === "homebrew_formula" ? inspect_formula(item.path) : item;
    const is_unchanged = current?.version === item.version && current.architecture === "intel";
    return is_unchanged ? [] : [`${item.name} has changed since it was scanned`];
}

function find_running_processes(item: Inventory_Item): string[] {
    return software_is_running(item.path) ? [`${item.name} is running; quit it first`] : [];
}

function find_formula_entanglements(item: Inventory_Item): string[] {
    if (item.kind !== "homebrew_formula") return [];
    const has_service = find_references(item.path).some(({ kind }) => kind === "launchd_plist");
    return [
        ...(item.dependents.length > 0 ? [`still needed by Intel ${item.dependents.join(", ")}`] : []),
        ...(has_service ? ["it runs as a service, and migrating service data is not supported yet"] : []),
    ];
}

/** For a recorded cask, brew install does nothing and reports success. */
function find_recorded_casks(strategy: Sealed_Strategy): string[] {
    return strategy.sources.flatMap((source) =>
        (source.kind === "homebrew_cask" && existsSync(join(layout.native_homebrew_prefix, "Caskroom", source.token)) ? [source.token] : []));
}

function find_destination_problems(strategy: Sealed_Strategy): string[] {
    const missing = strategy.destinations
        .filter((destination) => destination.disposition === "existing" && !find_native_destination(destination))
        .map(({ name, version_expression }) => `no native ${name} ${version_expression} is installed`);
    const needs_homebrew = strategy.sources.some(({ kind }) => kind !== "https_zip") && !existsSync(join(layout.native_homebrew_prefix, "bin/brew"));
    const recorded = find_recorded_casks(strategy).map((token) => `native Homebrew already records cask ${token} as installed, so it would not install it`);
    return [...missing, ...recorded, ...(needs_homebrew ? ["native Homebrew is not installed"] : [])];
}

export function find_blockers(item: Inventory_Item, strategy: Sealed_Strategy): Blocker[] {
    const violations = check_sealed_strategy(strategy);
    if (violations.length > 0) return make_blockers("precondition_failed", violations.map((violation) => `policy: ${violation}`));
    const needs_admin = strategy.privileges === "admin" ? ["it needs administrator rights, which Unrosetta does not use yet"] : [];
    return [
        ...make_blockers("needs_admin", needs_admin),
        ...make_blockers("precondition_failed", [
            ...find_applicability_problems(item, strategy), ...find_source_changes(item), ...find_running_processes(item),
            ...find_formula_entanglements(item), ...find_destination_problems(strategy),
        ]),
    ];
}
