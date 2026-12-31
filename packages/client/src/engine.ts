/**
 * The trusted execution engine. Strategies choose among its operations but cannot add any.
 * Every attempt ends verified, rolled back, or reported as incomplete.
 */
import { describe_error, log_fail, log_ok, type Attempt_Completion, type Observed_Product, type Postcondition, type Sealed_Strategy, type Strategy_Operation, type Verification_Result } from "@unrosetta/core";
import { close_attempt, list_attempts, open_attempt, type Attempt_Record } from "./attempt_log.ts";
import { find_native_destination } from "./destinations.ts";
import { with_exclusive_lock } from "./exclusive_lock.ts";
import { path_is_occupied } from "./file_system.ts";
import { install_from_source } from "./installers.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { Migration_Error } from "./migration_error.ts";
import { modes } from "./modes.ts";
import { find_blockers } from "./preconditions.ts";
import { find_quarantine_problems, list_quarantine_entries, original_is_in_place, quarantine_software, recover_unfinished_quarantine, restore_quarantine_entry, type Quarantine_Entry } from "./quarantine.ts";
import { forget_running_software } from "./running_software.ts";
import { backup_settings, settings_are_preserved, type Settings_Backup } from "./settings.ts";

type Migration = {
    attempt: Attempt_Record;
    item: Inventory_Item;
    strategy: Sealed_Strategy;
    settings: Settings_Backup[];
    quarantine: Quarantine_Entry | null;
};
type Rollback_Result = Attempt_Completion["rollback_result"];

const MIGRATED_REASON = "replaced by a native migration";
const FAILED_REPLACEMENT_REASON = "replacement that failed verification";

function observe_destinations(strategy: Sealed_Strategy): Observed_Product[] {
    return strategy.destinations.map(find_native_destination).filter((copy) => copy !== null)
        .map(({ product_id, name, version }) => ({ product_id, name, version }));
}

function quarantine_source({ attempt, item, strategy }: Migration): Quarantine_Entry {
    const { product_id, name, version, path } = item;
    try {
        return quarantine_software({
            product_id, name, version, original_path: path, reason: MIGRATED_REASON, attempt_id: attempt.start.attempt_id,
            strategy_id: strategy.strategy_id, revision_id: strategy.revision_id, replacement: observe_destinations(strategy)[0] ?? null,
        });
    } catch (error) {
        if (error instanceof Migration_Error) throw error;
        throw new Migration_Error("quarantine_failed", (error as Error).message.replace(/^FAIL /, ""));
    }
}

function install_unless_satisfied({ strategy }: Migration, source_id: string): void {
    if (strategy.destinations.every(find_native_destination)) return;
    install_from_source(strategy.sources.find((source) => source.source_id === source_id)!);
}

function run_operation(migration: Migration, operation: Strategy_Operation): void {
    switch (operation.op) {
        case "backup_settings":
            migration.settings = backup_settings(migration.attempt.start.attempt_id, migration.strategy.preserve);
            break;
        case "install":
            install_unless_satisfied(migration, operation.source_id);
            break;
        case "quarantine_source":
            migration.quarantine = quarantine_source(migration);
            break;
    }
    log_ok(`${operation.op} for ${migration.item.name}`);
}

function postcondition_holds({ attempt, strategy, settings, quarantine }: Migration, check: Postcondition): boolean {
    switch (check) {
        case "destination_native": return strategy.destinations.every(find_native_destination);
        case "settings_preserved": return settings_are_preserved(attempt.start.attempt_id, settings);
        case "source_inactive": return quarantine !== null && find_quarantine_problems(quarantine).length === 0;
    }
}

function verify_migration(migration: Migration): Verification_Result[] {
    return migration.strategy.postconditions.map(({ check }) => ({ check, passed: postcondition_holds(migration, check) }));
}

function find_active_quarantine(attempt_id: string): Quarantine_Entry | undefined {
    return list_quarantine_entries().find((entry) =>
        entry.attempt_id === attempt_id && entry.state === "quarantined" && entry.reason === MIGRATED_REASON);
}

/** A replacement that did not work out is set aside too, never deleted, to make room for the original. */
function roll_back(attempt_id: string): Rollback_Result {
    const entry = find_active_quarantine(attempt_id);
    if (!entry) return "not_needed";
    try {
        if (path_is_occupied(entry.original_path) && !original_is_in_place(entry)) {
            quarantine_software({ ...entry, version: null, reason: FAILED_REPLACEMENT_REASON, replacement: null });
        }
        restore_quarantine_entry(entry.entry_id);
        return "restored";
    } catch (error) {
        log_fail(`could not restore ${entry.name}: ${(error as Error).message}`);
        return "failed";
    }
}

function perform_migration(migration: Migration): Attempt_Record {
    forget_running_software();
    const [blocker] = find_blockers(migration.item, migration.strategy);
    if (blocker) throw new Migration_Error(blocker.classification, blocker.message);
    migration.strategy.operations.forEach((operation) => run_operation(migration, operation));
    const verification = verify_migration(migration);
    const failed = verification.filter(({ passed }) => !passed).map(({ check }) => check);
    if (failed.length > 0) throw new Migration_Error("verification_failed", `verification failed: ${failed.join(", ")}`);
    log_ok(`migrated ${migration.item.name}; the original can be restored from quarantine`);
    return close_attempt(migration.attempt, {
        outcome: "success", actual_destinations: observe_destinations(migration.strategy), verification,
        failure_classification: null, rollback_result: "not_needed",
    }, null);
}

/** What went wrong may also break the observation, and that must never stand in the way of the rollback. */
function observe_failed_migration(migration: Migration): Pick<Attempt_Completion, "actual_destinations" | "verification"> {
    if (!migration.quarantine) return { actual_destinations: [], verification: [] };
    try {
        return { actual_destinations: observe_destinations(migration.strategy), verification: verify_migration(migration) };
    } catch (error) {
        log_fail(`could not observe the result: ${describe_error(error)}`);
        return { actual_destinations: [], verification: [] };
    }
}

function fail_migration(migration: Migration, error: Error): Attempt_Record {
    const observation = observe_failed_migration(migration);
    const rollback_result = roll_back(migration.attempt.start.attempt_id);
    const local_message = error.message.replace(/^FAIL /, "");
    log_fail(`${migration.item.name} was not migrated: ${local_message}`);
    return close_attempt(migration.attempt, {
        outcome: rollback_result === "restored" ? "rolled_back" : "failure", ...observation,
        failure_classification: error instanceof Migration_Error ? error.classification : "unknown", rollback_result,
    }, local_message);
}

function recover_interrupted_attempt(attempt: Attempt_Record): void {
    const rollback_result = roll_back(attempt.start.attempt_id);
    log_ok(`closed the interrupted migration of ${attempt.start.source.name}; rollback: ${rollback_result}`);
    close_attempt(attempt, {
        outcome: "interrupted", actual_destinations: [], verification: [], failure_classification: "interrupted", rollback_result,
    }, "Unrosetta stopped before the migration finished.");
}

function recover_while_locked(): void {
    recover_unfinished_quarantine();
    list_attempts().filter(({ completion }) => completion === null).forEach(recover_interrupted_attempt);
}

export function recover_interrupted_attempts(): void {
    with_exclusive_lock(recover_while_locked);
}

/** approved_revision_id is what the user agreed to; content hashing makes it cover every detail of the strategy. */
export function execute_strategy(item: Inventory_Item, strategy: Sealed_Strategy, approved_revision_id: string): Attempt_Record {
    if (modes.dry_run) throw new Error("FAIL a dry run cannot execute strategies");
    if (approved_revision_id !== strategy.revision_id) throw new Error("FAIL this strategy revision was not approved");
    return with_exclusive_lock(() => {
        recover_while_locked();
        const migration: Migration = { attempt: open_attempt(item, strategy), item, strategy, settings: [], quarantine: null };
        try {
            return perform_migration(migration);
        } catch (error) {
            return fail_migration(migration, error as Error);
        }
    });
}
