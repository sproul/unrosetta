/** Copies settings aside before a migration, and proves afterwards that nothing was lost. */
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { make_private_directory, resolve_real_path, walk_files } from "./file_system.ts";
import { layout, state_path } from "./layout.ts";

export type Settings_Backup = { relative_path: string; digest: string };

function get_backup_path(attempt_id: string, relative_path: string): string {
    return state_path("attempts", attempt_id, "settings", relative_path);
}

function digest_tree(path: string): string {
    const files = statSync(path).isDirectory()
        ? [...walk_files(path)].filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort()
        : [path];
    const hash = createHash("sha256");
    files.forEach((file) => hash.update(file.slice(path.length)).update("\0").update(readFileSync(file)).update("\0"));
    return hash.digest("hex");
}

/** Dotfile managers keep links in the home folder, so the backup follows them to the real content. */
export function backup_settings(attempt_id: string, preserve: string[]): Settings_Backup[] {
    return preserve.flatMap((relative_path) => {
        const original_path = resolve_real_path(join(layout.home, relative_path));
        if (original_path === null) return [];
        const backup_path = get_backup_path(attempt_id, relative_path);
        make_private_directory(dirname(backup_path));
        cpSync(original_path, backup_path, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        return [{ relative_path, digest: digest_tree(original_path) }];
    });
}

/** The live settings must still exist, and the copy must match what they were before the migration. */
export function settings_are_preserved(attempt_id: string, backups: Settings_Backup[]): boolean {
    return backups.every(({ relative_path, digest }) => existsSync(join(layout.home, relative_path))
        && digest_tree(get_backup_path(attempt_id, relative_path)) === digest);
}
