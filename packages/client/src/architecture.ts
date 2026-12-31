import { basename, dirname, join, relative } from "node:path";
import { list_directory, walk_files } from "./file_system.ts";
import { read_macho, type Macho_Summary } from "./macho.ts";

/** "unsupported" is 32-bit or PowerPC code, which not even Rosetta can run. */
export type Architecture_Class = "intel" | "native" | "no_native_code" | "universal" | "unsupported";

/** Libraries, extensionless executables, and versioned names such as python3.11 or libz.so.1. */
const POSSIBLE_CODE_FILE = /(^[^.]+|\.(dylib|so|node|bundle|\d+))$/;
const INTEL_NAME = /(x86[_-]64|x64|amd64|intel|i386)/i;

export function classify_architectures(architectures: string[]): Architecture_Class {
    if (architectures.length === 0) return "no_native_code";
    if (architectures.includes("arm64")) return architectures.includes("x86_64") ? "universal" : "native";
    return architectures.includes("x86_64") ? "intel" : "unsupported";
}

/** Combines files that work together: one Intel-only file among them is enough to need Rosetta. */
export function classify_files_together(summaries: Macho_Summary[]): Architecture_Class {
    const classes = summaries.map(({ architectures }) => classify_architectures(architectures));
    const precedence: Architecture_Class[] = ["intel", "unsupported", "native", "universal"];
    return precedence.find((candidate) => classes.includes(candidate)) ?? "no_native_code";
}

export function read_macho_files(directory: string): { path: string; summary: Macho_Summary }[] {
    return [...walk_files(directory)]
        .filter((entry) => entry.isFile() && POSSIBLE_CODE_FILE.test(entry.name))
        .map((entry) => join(entry.parentPath, entry.name))
        .flatMap((path) => {
            const summary = read_macho(path);
            return summary ? [{ path, summary }] : [];
        });
}

/** Emacs-x86_64-10_14 beside Emacs-arm64-11 is a multi-architecture layout, not a Rosetta dependency. */
function has_native_sibling(path: string, bundle_path: string): boolean {
    for (let current = path; current !== bundle_path && current !== dirname(current); current = dirname(current)) {
        const match = INTEL_NAME.exec(basename(current));
        if (!match) continue;
        const prefix = basename(current).slice(0, match.index);
        const native_name = new RegExp(`^${RegExp.escape(prefix)}(arm64|aarch64)`, "i");
        if (list_directory(dirname(current)).some(({ name }) => native_name.test(name))) return true;
    }
    return false;
}

/** Bundle-relative paths of Intel-only code that has no arm64 equivalent in the bundle. */
export function find_intel_only_components(bundle_path: string): string[] {
    return read_macho_files(bundle_path)
        .filter(({ summary }) => classify_architectures(summary.architectures) === "intel")
        .filter(({ path }) => !has_native_sibling(path, bundle_path))
        .map(({ path }) => relative(bundle_path, path));
}
