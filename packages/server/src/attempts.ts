import { check_attempt_completion, check_attempt_start, sha256_hex, version_matches, type Attempt_Completion, type Attempt_Start, type Sealed_Strategy } from "@unrosetta/core";
import type { Database, Queryable } from "./database.ts";
import { Http_Error } from "./http_error.ts";

type Event_Kind = "completion" | "start";
type Recorded_Start = { installation_id: string; payload_sha256: string };

/**
 * Appending is serialized until commit, so event ids become visible in order. Without that, the
 * aggregator could move its checkpoint past an event that was numbered earlier but committed later.
 */
const APPEND_LOCK = 7_310_001;

async function append_event(database: Queryable, attempt_id: string, installation_id: string, event_kind: Event_Kind, payload: unknown): Promise<void> {
    await database.query(
        `INSERT INTO attempt_events (attempt_id, installation_id, event_kind, payload, payload_sha256)
         VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT (attempt_id, event_kind, payload_sha256) DO NOTHING`,
        [attempt_id, installation_id, event_kind, JSON.stringify(payload), sha256_hex(payload)]);
}

async function find_start(database: Queryable, attempt_id: string): Promise<Recorded_Start | undefined> {
    const rows = await database.query<Recorded_Start>(
        "SELECT installation_id, payload_sha256 FROM attempt_events WHERE attempt_id = $1 AND event_kind = 'start'", [attempt_id]);
    return rows[0];
}

function check_ownership(start: Recorded_Start, installation_id: string): void {
    if (start.installation_id !== installation_id) throw new Http_Error(403, "this attempt belongs to another installation");
}

function refuse_invalid(violations: string[]): void {
    if (violations.length > 0) throw new Http_Error(400, "invalid attempt record", violations);
}

async function append_exclusively(database: Database, action: (transaction: Queryable) => Promise<void>): Promise<void> {
    await database.transaction(async (transaction) => {
        await transaction.query("SELECT pg_advisory_xact_lock($1)", [APPEND_LOCK]);
        await action(transaction);
    });
}

export async function record_attempt_start(database: Database, installation_id: string, attempt_id: string, record: unknown): Promise<void> {
    refuse_invalid(check_attempt_start(record));
    if ((record as Attempt_Start).attempt_id !== attempt_id) throw new Http_Error(400, "attempt_id does not match the address");
    await append_exclusively(database, async (transaction) => {
        const existing = await find_start(transaction, attempt_id);
        if (existing) check_ownership(existing, installation_id);
        if (existing && existing.payload_sha256 !== sha256_hex(record)) throw new Http_Error(409, "this attempt was already started differently");
        if (!existing) await append_event(transaction, attempt_id, installation_id, "start", record);
    });
}

/** A different completion for the same attempt is a correction; the latest one counts. */
export async function record_attempt_completion(database: Database, installation_id: string, attempt_id: string, record: unknown): Promise<void> {
    refuse_invalid(check_attempt_completion(record));
    await append_exclusively(database, async (transaction) => {
        const start = await find_start(transaction, attempt_id);
        if (!start) throw new Http_Error(409, "report the start of this attempt first");
        check_ownership(start, installation_id);
        await append_event(transaction, attempt_id, installation_id, "completion", record);
    });
}

async function load_attempt(database: Queryable, attempt_id: string, installation_id: string): Promise<{ start?: Attempt_Start; completion?: Attempt_Completion }> {
    const events = await database.query<{ event_kind: Event_Kind; payload: unknown }>(
        "SELECT event_kind, payload FROM attempt_events WHERE attempt_id = $1 AND installation_id = $2 ORDER BY event_id", [attempt_id, installation_id]);
    return Object.fromEntries(events.map(({ event_kind, payload }) => [event_kind, payload]));
}

/** Evidence is a claim by the contributor: it is required, but it is not proof of safety. */
export async function find_evidence_problems(database: Queryable, strategy: Sealed_Strategy, attempt_id: string, installation_id: string): Promise<string[]> {
    const { start, completion } = await load_attempt(database, attempt_id, installation_id);
    if (!start || !completion) return ["this installation has not reported that attempt"];
    if (start.revision_id !== strategy.revision_id) return ["the attempt used another revision"];
    if (completion.outcome !== "success") return ["the attempt did not succeed"];
    const passed = new Set(completion.verification.filter((result) => result.passed).map(({ check }) => check));
    const unverified = strategy.postconditions.filter(({ check }) => !passed.has(check)).map(({ check }) => `${check} was not verified`);
    const unobserved = strategy.destinations
        .filter((destination) => !completion.actual_destinations.some(({ product_id, version }) =>
            product_id === destination.product_id && version_matches(destination.version_expression, version)))
        .map(({ product_id }) => `destination ${product_id} was not observed`);
    return [...unverified, ...unobserved];
}
