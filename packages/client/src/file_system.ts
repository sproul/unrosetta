import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync, type Dirent } from "node:fs";
import { dirname, join, sep } from "node:path";
import { randomUUID } from "node:crypto";

const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIRECTORY_MODE = 0o700;

export function is_inside(path: string, directory: string): boolean {
    return path === directory || path.startsWith(directory + sep);
}

/** Unreadable and missing directories list as empty: an unprivileged scan cannot see everything. */
export function list_directory(directory: string): Dirent[] {
    try {
        return readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        if (["EACCES", "ENOENT", "ENOTDIR", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
        throw error;
    }
}

/** Yields non-directories depth first without following symlinks. */
export function* walk_files(directory: string): Generator<Dirent> {
    for (const entry of list_directory(directory)) {
        if (entry.isDirectory()) yield* walk_files(join(directory, entry.name));
        else yield entry;
    }
}

export function resolve_real_path(path: string): string | null {
    try {
        return realpathSync(path);
    } catch {
        return null;
    }
}

/** True for anything at the path, including a dangling symlink. */
export function path_is_occupied(path: string): boolean {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function make_private_directory(directory: string): void {
    mkdirSync(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
}

/** Write-then-rename, so a crash leaves either the old document or the new one. */
export function write_json_atomically(path: string, value: unknown): void {
    make_private_directory(dirname(path));
    const temporary_path = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary_path, JSON.stringify(value, null, 2) + "\n", { mode: PRIVATE_FILE_MODE, flush: true });
    renameSync(temporary_path, path);
}

/** Our own state must be intact; a damaged file is fatal and needs a human to look at it. */
export function read_json_file<T>(path: string): T {
    try {
        return JSON.parse(readFileSync(path, "utf8")) as T;
    } catch (error) {
        throw new Error(`FAIL cannot read ${path}: ${(error as Error).message}`);
    }
}

export function read_json_file_if_present<T>(path: string): T | null {
    return existsSync(path) ? read_json_file<T>(path) : null;
}

export function list_json_files(directory: string): string[] {
    return list_directory(directory).filter(({ name }) => name.endsWith(".json")).map(({ name }) => join(directory, name)).sort();
}
