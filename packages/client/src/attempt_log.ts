/** Local journal of every attempt. An attempt without a completion was interrupted. */
import { randomUUID } from "node:crypto";
import type { Attempt_Completion, Attempt_Start, Sealed_Strategy } from "@unrosetta/core";
import client_package from "../package.json" with { type: "json" };
import { require_command_output } from "./command_runner.ts";
import { list_json_files, read_json_file, write_json_atomically } from "./file_system.ts";
import { with_exclusive_lock } from "./exclusive_lock.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { state_path } from "./layout.ts";

export type Report_State = "accepted" | "refused" | "unsent";
export type Attempt_Record = {
    start: Attempt_Start;
    completion: Attempt_Completion | null;
    /** Kept so that a successful local discovery can be contributed later. */
    strategy: Sealed_Strategy;
    /** Shown to the user; never reported. */
    local_message: string | null;
    start_report: Report_State;
    completion_report: Report_State;
};

export const CLIENT_VERSION = client_package.version;

export function get_macos_version(): string {
    return require_command_output("/usr/bin/sw_vers", ["-productVersion"]).trim();
}

export function save_attempt(attempt: Attempt_Record): void {
    write_json_atomically(state_path("attempts", `${attempt.start.attempt_id}.json`), attempt);
}

export function list_attempts(): Attempt_Record[] {
    return list_json_files(state_path("attempts")).map((path) => read_json_file<Attempt_Record>(path))
        .sort((a, b) => a.start.started_at.localeCompare(b.start.started_at));
}

export function require_attempt(attempt_id: string): Attempt_Record {
    const attempt = list_attempts().find(({ start }) => start.attempt_id === attempt_id);
    if (!attempt) throw new Error(`FAIL no attempt ${attempt_id}`);
    return attempt;
}

/** Reads again under the lock, because a migration may have finished while the report was on its way. */
export function save_report_state(attempt_id: string, changes: Partial<Pick<Attempt_Record, "completion_report" | "start_report">>): Attempt_Record {
    return with_exclusive_lock(() => {
        const updated = { ...require_attempt(attempt_id), ...changes };
        save_attempt(updated);
        return updated;
    });
}

export function open_attempt({ product_id, name, version }: Inventory_Item, strategy: Sealed_Strategy): Attempt_Record {
    const start: Attempt_Start = {
        attempt_id: randomUUID(), parent_attempt_id: null, attempt_role: "single",
        strategy_id: strategy.strategy_id, revision_id: strategy.revision_id, category: strategy.category,
        strategy_authorship: strategy.authorship, macos_version: get_macos_version(), client_version: CLIENT_VERSION, architecture: "arm64",
        source: { product_id, name, version }, intended_destinations: strategy.destinations, started_at: new Date().toISOString(),
    };
    const attempt: Attempt_Record = { start, completion: null, strategy, local_message: null, start_report: "unsent", completion_report: "unsent" };
    save_attempt(attempt);
    return attempt;
}

export function close_attempt(attempt: Attempt_Record, result: Omit<Attempt_Completion, "completed_at">, local_message: string | null): Attempt_Record {
    const closed = { ...attempt, completion: { completed_at: new Date().toISOString(), ...result }, local_message };
    save_attempt(closed);
    return closed;
}
