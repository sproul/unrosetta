/** Finds what makes software discoverable or startable from outside its own directory. */
import { lstatSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { is_inside, list_directory, resolve_real_path, walk_files } from "./file_system.ts";
import { list_launchd_jobs } from "./launchd.ts";
import { layout } from "./layout.ts";

export type Reference =
    | { kind: "launchd_plist"; path: string; label: string }
    | { kind: "symlink"; path: string; target: string };

const HOMEBREW_LINK_DIRECTORIES = ["Frameworks", "bin", "etc", "include", "lib", "opt", "sbin", "share", "var/homebrew/linked"];

function list_candidate_links(source_path: string): string[] {
    const cellar = join(layout.intel_homebrew_prefix, "Cellar");
    const directories = is_inside(source_path, cellar)
        ? HOMEBREW_LINK_DIRECTORIES.flatMap((name) => [...walk_files(join(layout.intel_homebrew_prefix, name))])
        : layout.command_line_roots.flatMap(list_directory);
    return directories.filter((entry) => entry.isSymbolicLink()).map((entry) => join(entry.parentPath, entry.name));
}

function find_symlinks(source_path: string): Reference[] {
    return [...new Set(list_candidate_links(source_path))].flatMap((path) => {
        const target = readlinkSync(path);
        const real_path = resolve_real_path(path) ?? resolve(dirname(path), target);
        return is_inside(real_path, source_path) ? [{ kind: "symlink" as const, path, target }] : [];
    });
}

function find_launchd_jobs(source_path: string): Reference[] {
    return list_launchd_jobs()
        .filter(({ program }) => program !== null && is_inside(resolve_real_path(program) ?? program, source_path))
        .filter(({ plist_path }) => !lstatSync(plist_path).isSymbolicLink())
        .map(({ plist_path, label }) => ({ kind: "launchd_plist", path: plist_path, label }));
}

export function find_references(source_path: string): Reference[] {
    return [...find_symlinks(source_path), ...find_launchd_jobs(source_path)];
}
