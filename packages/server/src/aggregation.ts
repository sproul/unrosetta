/**
 * Incremental statistics. Each batch is one transaction that updates the attempt states, the
 * counters and the checkpoint together, so a crash repeats a batch instead of half-applying it.
 */
import type { Attempt_Completion, Attempt_Outcome, Attempt_Start, Observed_Product } from "@unrosetta/core";
import type { Database, Queryable } from "./database.ts";

type Attempt_Event = { event_id: number; attempt_id: string; installation_id: string; event_kind: "completion" | "start"; payload: unknown };
type Attempt_State = { start: Attempt_Start; completion: Attempt_Completion | null };
type Outcome_Column = "failures" | "interrupted" | "rolled_back" | "successes";
type Counter_Key = { dimension: string; key: string };
type Counter_Delta = Counter_Key & Record<Outcome_Column, number>;

export const COUNTER_DIMENSIONS = ["ai_model", "category", "composite_parent", "destination", "macos", "revision", "source", "strategy"] as const;
const OUTCOME_COLUMNS: Record<Attempt_Outcome, Outcome_Column> = {
    failure: "failures", interrupted: "interrupted", rolled_back: "rolled_back", success: "successes",
};
const DEFAULT_BATCH_SIZE = 1000;

function make_product_key({ product_id, version }: Observed_Product): string {
    return `${product_id}@${version ?? "unknown"}`;
}

function list_counter_keys({ start, completion }: Attempt_State): Counter_Key[] {
    if (!completion) return [];
    if (start.attempt_role === "composite_parent") return [{ dimension: "composite_parent", key: start.category }];
    return [
        { dimension: "ai_model", key: start.strategy_authorship.model_id },
        { dimension: "category", key: start.category },
        { dimension: "macos", key: start.macos_version },
        { dimension: "source", key: make_product_key(start.source) },
        ...(start.revision_id ? [{ dimension: "revision", key: start.revision_id }] : []),
        ...(start.strategy_id ? [{ dimension: "strategy", key: start.strategy_id }] : []),
        ...[...new Set(completion.actual_destinations.map(make_product_key))].map((key) => ({ dimension: "destination", key })),
    ];
}

class Counter_Deltas {
    private readonly deltas = new Map<string, Counter_Delta>();

    add(state: Attempt_State, amount: -1 | 1): void {
        for (const { dimension, key } of list_counter_keys(state)) {
            const delta = this.deltas.get(`${dimension} ${key}`) ?? { dimension, key, failures: 0, interrupted: 0, rolled_back: 0, successes: 0 };
            delta[OUTCOME_COLUMNS[state.completion!.outcome]] += amount;
            this.deltas.set(`${dimension} ${key}`, delta);
        }
    }

    list(): Counter_Delta[] {
        return [...this.deltas.values()];
    }
}

async function load_state(transaction: Queryable, attempt_id: string): Promise<Attempt_State | null> {
    const rows = await transaction.query<Attempt_State>("SELECT start, completion FROM attempt_states WHERE attempt_id = $1", [attempt_id]);
    return rows[0] ?? null;
}

async function save_state(transaction: Queryable, { attempt_id, installation_id }: Attempt_Event, { start, completion }: Attempt_State): Promise<void> {
    await transaction.query(
        `INSERT INTO attempt_states (attempt_id, installation_id, revision_id, strategy_id, start, completion, outcome, failure_classification)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)
         ON CONFLICT (attempt_id) DO UPDATE SET completion = excluded.completion, outcome = excluded.outcome, failure_classification = excluded.failure_classification`,
        [attempt_id, installation_id, start.revision_id, start.strategy_id, JSON.stringify(start), completion && JSON.stringify(completion),
            completion?.outcome ?? null, completion?.failure_classification ?? null]);
}

async function apply_event(transaction: Queryable, event: Attempt_Event, deltas: Counter_Deltas): Promise<void> {
    const previous = await load_state(transaction, event.attempt_id);
    if (event.event_kind === "completion" && !previous) throw new Error(`FAIL attempt ${event.attempt_id} completed without a start`);
    const current: Attempt_State = event.event_kind === "start"
        ? { start: event.payload as Attempt_Start, completion: null }
        : { start: previous!.start, completion: event.payload as Attempt_Completion };
    if (previous) deltas.add(previous, -1);
    deltas.add(current, 1);
    await save_state(transaction, event, current);
}

async function save_counter_delta(transaction: Queryable, { dimension, key, successes, failures, interrupted, rolled_back }: Counter_Delta): Promise<void> {
    await transaction.query(
        `INSERT INTO attempt_counters AS c (dimension, key, successes, failures, interrupted, rolled_back, total)
         VALUES ($1, $2, $3::int, $4::int, $5::int, $6::int, $3::int + $4::int + $5::int + $6::int)
         ON CONFLICT (dimension, key) DO UPDATE SET successes = c.successes + excluded.successes, failures = c.failures + excluded.failures,
             interrupted = c.interrupted + excluded.interrupted, rolled_back = c.rolled_back + excluded.rolled_back, total = c.total + excluded.total`,
        [dimension, key, successes, failures, interrupted, rolled_back]);
}

/** Distinct installations cannot be counted by adding deltas, so touched rows are recounted. */
async function recount_independent_successes(transaction: Queryable, deltas: Counter_Delta[]): Promise<void> {
    for (const [dimension, column] of [["revision", "revision_id"], ["strategy", "strategy_id::text"]] as const) {
        await transaction.query(
            `UPDATE attempt_counters SET independent_successes = (SELECT count(DISTINCT installation_id) FROM attempt_states
                 WHERE ${column} = key AND outcome = 'success' AND start->>'attempt_role' <> 'composite_parent')
             WHERE dimension = $1 AND key = ANY($2::text[])`, [dimension, deltas.filter((delta) => delta.dimension === dimension).map(({ key }) => key)]);
    }
}

async function aggregate_batch(transaction: Queryable, batch_size: number): Promise<number> {
    const [checkpoint] = await transaction.query<{ last_event_id: number }>("SELECT last_event_id::float8 AS last_event_id FROM aggregation_checkpoint FOR UPDATE");
    const events = await transaction.query<Attempt_Event>(
        "SELECT event_id::float8 AS event_id, attempt_id, installation_id, event_kind, payload FROM attempt_events WHERE attempt_events.event_id > $1 ORDER BY attempt_events.event_id LIMIT $2",
        [checkpoint!.last_event_id, batch_size]);
    const deltas = new Counter_Deltas();
    for (const event of events) await apply_event(transaction, event, deltas);
    for (const delta of deltas.list()) await save_counter_delta(transaction, delta);
    await recount_independent_successes(transaction, deltas.list());
    await transaction.query("UPDATE aggregation_checkpoint SET last_event_id = $1, updated_at = now()", [events.at(-1)?.event_id ?? checkpoint!.last_event_id]);
    return events.length;
}

export async function aggregate_new_events(database: Database, batch_size = DEFAULT_BATCH_SIZE): Promise<number> {
    let processed = 0;
    for (let batch = batch_size; batch === batch_size; processed += batch) {
        batch = await database.transaction((transaction) => aggregate_batch(transaction, batch_size));
    }
    return processed;
}

/** Discards everything derived and replays the append-only events. */
export async function rebuild_statistics(database: Database): Promise<number> {
    await database.transaction(async (transaction) => {
        await transaction.query("UPDATE aggregation_checkpoint SET last_event_id = 0");
        await transaction.query("DELETE FROM attempt_counters");
        await transaction.query("DELETE FROM attempt_states");
    });
    return aggregate_new_events(database);
}

export async function load_statistics(database: Queryable, dimension: string): Promise<{ updated_at: Date | null; counters: unknown[] }> {
    const counters = await database.query(
        "SELECT key, total, successes, failures, interrupted, rolled_back, independent_successes FROM attempt_counters WHERE dimension = $1 ORDER BY total DESC, key LIMIT 1000", [dimension]);
    return { updated_at: await load_statistics_time(database), counters };
}

export async function load_statistics_time(database: Queryable): Promise<Date | null> {
    const [row] = await database.query<{ updated_at: Date | null }>("SELECT updated_at FROM aggregation_checkpoint");
    return row!.updated_at;
}
