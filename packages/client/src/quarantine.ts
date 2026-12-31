/**
 * Local software quarantine: recoverable deactivation, never deletion, never expiry.
 * (Unrelated to the com.apple.quarantine attribute and to server-side strategy quarantine.)
 *
 * Software is renamed into a container directory whose permissions are then removed, so neither
 * LaunchServices nor a shell can reach it. The manifest entry is written before anything moves,
 * so every crash point can be recovered.
 */
import { randomUUID } from "node:crypto";
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { log_fail, log_ok, type Observed_Product } from "@unrosetta/core";
import { run_command } from "./command_runner.ts";
import { is_inside, list_json_files, make_private_directory, path_is_occupied, PRIVATE_DIRECTORY_MODE, read_json_file, write_json_atomically } from "./file_system.ts";
import { layout, state_path } from "./layout.ts";
import { Migration_Error } from "./migration_error.ts";
import { find_references, type Reference } from "./references.ts";

export type Quarantine_Request = Observed_Product & {
    original_path: string;
    reason: string;
    strategy_id: string | null;
    revision_id: string | null;
    attempt_id: string;
    replacement: Observed_Product | null;
};
type Payload_Identity = { device: number; inode: number; mode: number; uid: number; gid: number; modified_ms: number };
export type Quarantine_Entry = Quarantine_Request & {
    entry_id: string;
    state: "abandoned" | "pending" | "quarantined" | "restored";
    quarantined_at: string;
    restored_at: string | null;
    payload_path: string;
    identity: Payload_Identity;
    references: Reference[];
};

const SEALED_MODE = 0o000;
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

function get_container(entry_id: string): string {
    return state_path("quarantine", entry_id);
}

export function save_quarantine_entry(entry: Quarantine_Entry): void {
    write_json_atomically(state_path("manifest", `${entry.entry_id}.json`), entry);
}

export function list_quarantine_entries(): Quarantine_Entry[] {
    return list_json_files(state_path("manifest")).map((path) => read_json_file<Quarantine_Entry>(path))
        .sort((a, b) => a.quarantined_at.localeCompare(b.quarantined_at));
}

function require_quarantine_entry(entry_id: string): Quarantine_Entry {
    const entry = list_quarantine_entries().find((candidate) => candidate.entry_id === entry_id);
    if (!entry) throw new Error(`FAIL no quarantine entry ${entry_id}`);
    return entry;
}

function read_identity(path: string): Payload_Identity {
    const { dev, ino, mode, uid, gid, mtimeMs } = lstatSync(path);
    return { device: dev, inode: ino, mode, uid, gid, modified_ms: mtimeMs };
}

function require_writable(path: string): void {
    try {
        accessSync(path, constants.W_OK);
    } catch {
        throw new Migration_Error("needs_admin", `moving software needs administrator rights over ${path}`);
    }
}

function check_source_is_movable(source_path: string): void {
    const source = lstatSync(source_path, { throwIfNoEntry: false });
    if (!source) throw new Error(`FAIL ${source_path} does not exist`);
    if (source.isSymbolicLink()) throw new Error(`FAIL ${source_path} is a symlink, not software`);
    if (is_inside(source_path, layout.state_directory) || is_inside(layout.state_directory, source_path)) {
        throw new Error(`FAIL ${source_path} overlaps the Unrosetta state directory`);
    }
    make_private_directory(state_path("quarantine"));
    if (source.dev !== lstatSync(state_path("quarantine")).dev) {
        throw new Error(`FAIL ${source_path} is on another volume, so it cannot be moved atomically`);
    }
    [source_path, dirname(source_path)].forEach(require_writable);
}

function get_parked_plist_path(entry: Quarantine_Entry, reference: Reference): string {
    return join(get_container(entry.entry_id), "references", `${entry.references.indexOf(reference)}-${basename(reference.path)}`);
}

function deactivate_reference(entry: Quarantine_Entry, reference: Reference): void {
    if (!path_is_occupied(reference.path)) return;
    switch (reference.kind) {
        case "launchd_plist":
            run_command("/bin/launchctl", ["bootout", `gui/${process.getuid!()}/${reference.label}`]);
            renameSync(reference.path, get_parked_plist_path(entry, reference));
            return;
        case "symlink":
            unlinkSync(reference.path);
    }
}

/** A restored launch agent starts at the next login; restoring never starts software by itself. */
function reactivate_reference(entry: Quarantine_Entry, reference: Reference): void {
    switch (reference.kind) {
        case "launchd_plist": {
            const parked_path = get_parked_plist_path(entry, reference);
            if (path_is_occupied(parked_path) && !path_is_occupied(reference.path)) renameSync(parked_path, reference.path);
            return;
        }
        case "symlink":
            if (!path_is_occupied(reference.path)) symlinkSync(reference.target, reference.path);
    }
}

function unseal_container(entry: Quarantine_Entry): void {
    chmodSync(get_container(entry.entry_id), PRIVATE_DIRECTORY_MODE);
}

function finish_quarantine(entry: Quarantine_Entry): Quarantine_Entry {
    entry.references.forEach((reference) => deactivate_reference(entry, reference));
    run_command(LSREGISTER, ["-u", entry.original_path]);
    chmodSync(get_container(entry.entry_id), SEALED_MODE);
    const finished: Quarantine_Entry = { ...entry, state: "quarantined" };
    save_quarantine_entry(finished);
    return finished;
}

/** The inode survives a rename, so it tells the quarantined software from anything else at the same path. */
export function original_is_in_place({ original_path, identity }: Quarantine_Entry): boolean {
    return lstatSync(original_path, { throwIfNoEntry: false })?.ino === identity.inode;
}

/** Puts the payload and its references back. The caller has checked for conflicts. Safe to repeat after a crash. */
function move_payload_back(entry: Quarantine_Entry): void {
    unseal_container(entry);
    if (!original_is_in_place(entry)) renameSync(entry.payload_path, entry.original_path);
    entry.references.forEach((reference) => reactivate_reference(entry, reference));
}

function make_pending_entry(request: Quarantine_Request): Quarantine_Entry {
    const entry_id = randomUUID();
    return {
        ...request, entry_id, state: "pending", quarantined_at: new Date().toISOString(), restored_at: null,
        payload_path: join(get_container(entry_id), `${basename(request.original_path)}.quarantined`),
        identity: read_identity(request.original_path), references: find_references(request.original_path),
    };
}

export function quarantine_software(request: Quarantine_Request): Quarantine_Entry {
    check_source_is_movable(request.original_path);
    const entry = make_pending_entry(request);
    entry.references.forEach(({ path }) => require_writable(dirname(path)));
    mkdirSync(join(get_container(entry.entry_id), "references"), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    save_quarantine_entry(entry);
    try {
        renameSync(entry.original_path, entry.payload_path);
        const finished = finish_quarantine(entry);
        const problems = find_quarantine_problems(finished);
        if (problems.length > 0) throw new Error(`FAIL quarantine did not deactivate the software: ${problems.join("; ")}`);
        return finished;
    } catch (error) {
        move_payload_back(entry);
        save_quarantine_entry({ ...entry, state: "abandoned" });
        throw error;
    }
}

/** Once something else is installed at the original path, links to it belong to that successor. */
function find_active_references(entry: Quarantine_Entry): Reference[] {
    if (path_is_occupied(entry.original_path) && !original_is_in_place(entry)) return [];
    const current_paths = new Set(find_references(entry.original_path).map(({ path }) => path));
    return entry.references.filter(({ path }) => current_paths.has(path));
}

/** Checks that the software is really there to be restored. */
function find_payload_problems(entry: Quarantine_Entry): string[] {
    if (entry.state !== "quarantined") return [`the entry is ${entry.state}`];
    const container = get_container(entry.entry_id);
    if (!path_is_occupied(container)) return ["the quarantine container is missing"];
    unseal_container(entry);
    const payload = lstatSync(entry.payload_path, { throwIfNoEntry: false });
    chmodSync(container, SEALED_MODE);
    if (!payload) return ["the quarantined software is missing"];
    return payload.ino === entry.identity.inode ? [] : ["the quarantined software was replaced"];
}

/** Verifies deactivation on disk instead of trusting the manifest. Empty means verified. */
export function find_quarantine_problems(entry: Quarantine_Entry): string[] {
    const container = lstatSync(get_container(entry.entry_id), { throwIfNoEntry: false });
    const is_sealed = container !== undefined && (container.mode & 0o777) === SEALED_MODE;
    return [
        ...(is_sealed ? [] : ["the container is not sealed"]),
        ...find_payload_problems(entry),
        ...(original_is_in_place(entry) ? ["the software is still at its original path"] : []),
        ...find_active_references(entry).map(({ path }) => `${path} still points to it`),
    ];
}

function find_restore_conflicts(entry: Quarantine_Entry): string[] {
    const occupied = [entry.original_path, ...entry.references.map(({ path }) => path)].filter(path_is_occupied);
    return [
        ...occupied.map((path) => `${path} is occupied`),
        ...(path_is_occupied(dirname(entry.original_path)) ? [] : [`${dirname(entry.original_path)} no longer exists`]),
    ];
}

/**
 * Explicit restoration. Never overwrites: any conflict stops it before the first change. If the
 * software is already back, an earlier restore was interrupted, and only the rest remains to be done.
 */
export function restore_quarantine_entry(entry_id: string): Quarantine_Entry {
    const entry = require_quarantine_entry(entry_id);
    const is_resuming = entry.state === "quarantined" && original_is_in_place(entry);
    const problems = is_resuming ? [] : [...find_payload_problems(entry), ...find_restore_conflicts(entry)];
    if (problems.length > 0) throw new Error(`FAIL cannot restore ${entry.name}: ${problems.join("; ")}`);
    move_payload_back(entry);
    const restored: Quarantine_Entry = { ...entry, state: "restored", restored_at: new Date().toISOString() };
    save_quarantine_entry(restored);
    log_ok(`restored ${entry.name} to ${entry.original_path}`);
    return restored;
}

function recover_pending_entry(entry: Quarantine_Entry): void {
    unseal_container(entry);
    if (path_is_occupied(entry.payload_path)) {
        finish_quarantine(entry);
        log_ok(`completed the interrupted quarantine of ${entry.name}`);
        return;
    }
    if (!path_is_occupied(entry.original_path)) {
        log_fail(`${entry.name} is neither at ${entry.original_path} nor in quarantine`);
        return;
    }
    entry.references.forEach((reference) => reactivate_reference(entry, reference));
    save_quarantine_entry({ ...entry, state: "abandoned" });
    log_ok(`abandoned a quarantine of ${entry.name} that never started`);
}

export function recover_unfinished_quarantine(): void {
    list_quarantine_entries().filter(({ state }) => state === "pending").forEach(recover_pending_entry);
}
