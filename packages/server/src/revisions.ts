import { check_sealed_strategy, sha256_hex, type Catalog_Entry, type Maturity, type Sealed_Strategy, type Security_State, type Strategy_Stats } from "@unrosetta/core";
import { find_evidence_problems } from "./attempts.ts";
import type { Database, Queryable } from "./database.ts";
import { Http_Error } from "./http_error.ts";

export type Revision_Row = {
    revision_id: string;
    strategy_id: string;
    content: Sealed_Strategy;
    fingerprint: string;
    contributor_installation_id: string;
    evidence_attempt_id: string;
    security_state: Security_State;
    state_reason: string | null;
    maturity: Maturity;
    submitted_at: Date;
    signed_envelope: unknown;
};
export type Review_Record = { stage: string; passed: boolean; findings: string[]; reviewer: string; reviewed_at: Date };

/** Each submission costs an AI review, so one installation gets only a few per day. */
const DAILY_SUBMISSIONS_PER_INSTALLATION = 10;
const STATE_CHANGES: Record<Security_State, Security_State[]> = {
    approved: ["quarantined", "revoked"],
    pending: ["rejected"],
    quarantined: ["approved", "revoked"],
    rejected: [],
    revoked: [],
};

export async function write_audit_entry(database: Queryable, actor: string, action: string, subject: string, detail: string | null): Promise<void> {
    await database.query("INSERT INTO audit_log (actor, action, subject, detail) VALUES ($1, $2, $3, $4)", [actor, action, subject, detail]);
}

/** Identifies what a strategy does, ignoring who wrote it, when, and its remarks. */
function compute_fingerprint({ strategy_id: _id, revision_id: _revision, created_at: _created, authorship: _author, limitations: _remarks, ...behavior }: Sealed_Strategy): string {
    return sha256_hex(behavior);
}

async function check_submission_quota(database: Queryable, installation_id: string): Promise<void> {
    const [row] = await database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM strategy_revisions WHERE contributor_installation_id = $1 AND submitted_at > now() - interval '1 day'", [installation_id]);
    if (row!.count >= DAILY_SUBMISSIONS_PER_INSTALLATION) throw new Http_Error(429, "too many submissions today");
}

async function check_strategy_ownership(database: Queryable, strategy_id: string, installation_id: string): Promise<void> {
    const rows = await database.query(
        "SELECT 1 FROM strategy_revisions WHERE strategy_id = $1 AND contributor_installation_id <> $2 LIMIT 1", [strategy_id, installation_id]);
    if (rows.length > 0) throw new Http_Error(409, "this strategy_id belongs to another contributor; submit under a new one");
}

/** A new product is named after its id until the signer approves a revision; submitters cannot name products. */
async function insert_revision(database: Queryable, strategy: Sealed_Strategy, installation_id: string, evidence_attempt_id: string): Promise<void> {
    const { product, revision_id, strategy_id } = strategy;
    await database.query("INSERT INTO products (product_id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING", [product.product_id]);
    await database.query(
        `INSERT INTO strategy_revisions (revision_id, strategy_id, product_id, content, fingerprint, contributor_installation_id, evidence_attempt_id)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7) ON CONFLICT (revision_id) DO NOTHING`,
        [revision_id, strategy_id, product.product_id, JSON.stringify(strategy), compute_fingerprint(strategy), installation_id, evidence_attempt_id]);
    await write_audit_entry(database, installation_id, "submit", revision_id, null);
}

export async function submit_revision(database: Database, installation_id: string, submission: any): Promise<string> {
    const strategy = submission?.strategy as Sealed_Strategy;
    const evidence_attempt_id = String(submission?.evidence_attempt_id);
    if (typeof strategy !== "object" || strategy === null || !/^[0-9a-f-]{36}$/.test(evidence_attempt_id)) {
        throw new Http_Error(400, "a submission has a strategy and an evidence_attempt_id");
    }
    const violations = check_sealed_strategy(strategy);
    if (violations.length > 0) throw new Http_Error(422, "the strategy violates policy", violations);
    await database.transaction(async (transaction) => {
        await check_submission_quota(transaction, installation_id);
        await check_strategy_ownership(transaction, strategy.strategy_id, installation_id);
        const problems = await find_evidence_problems(transaction, strategy, evidence_attempt_id, installation_id);
        if (problems.length > 0) throw new Http_Error(422, "the evidence is insufficient", problems);
        await insert_revision(transaction, strategy, installation_id, evidence_attempt_id);
    });
    return strategy.revision_id;
}

export async function change_security_state(database: Queryable, revision_id: string, state: Security_State, actor: string, reason: string): Promise<void> {
    const allowed_from = Object.entries(STATE_CHANGES).filter(([, targets]) => targets.includes(state)).map(([from]) => from);
    const changed = await database.query(
        "UPDATE strategy_revisions SET security_state = $2, state_reason = $3 WHERE revision_id = $1 AND security_state = ANY($4::text[]) RETURNING revision_id",
        [revision_id, state, reason, allowed_from]);
    if (changed.length === 0) throw new Error(`FAIL revision ${revision_id} cannot become ${state}`);
    await write_audit_entry(database, actor, state, revision_id, reason);
}

export async function find_duplicate(database: Queryable, { revision_id, fingerprint }: Revision_Row): Promise<string | null> {
    const rows = await database.query<{ revision_id: string }>(
        `SELECT revision_id FROM strategy_revisions WHERE fingerprint = $1 AND revision_id <> $2
         AND (security_state IN ('approved', 'quarantined', 'revoked') OR review_passed) LIMIT 1`, [fingerprint, revision_id]);
    return rows[0]?.revision_id ?? null;
}

export async function load_reviews(database: Queryable, revision_id: string): Promise<Review_Record[]> {
    return database.query<Review_Record>("SELECT stage, passed, findings, reviewer, reviewed_at FROM review_records WHERE revision_id = $1 ORDER BY review_id", [revision_id]);
}

export async function load_submission_status(database: Queryable, revision_id: string) {
    const [row] = await database.query<Pick<Revision_Row, "maturity" | "revision_id" | "security_state" | "state_reason">>(
        "SELECT revision_id, security_state, state_reason, maturity FROM strategy_revisions WHERE revision_id = $1", [revision_id]);
    return row ? { ...row, reviews: await load_reviews(database, revision_id) } : null;
}

export type Public_Revision = Catalog_Entry & Pick<Revision_Row, "signed_envelope" | "state_reason" | "submitted_at">;

function make_public_revision(row: Revision_Row & Strategy_Stats): Public_Revision {
    const { content, security_state, maturity, state_reason, submitted_at, signed_envelope, successes, failures, interrupted, rolled_back, total, independent_successes } = row;
    return { strategy: content, security_state, maturity, state_reason, submitted_at, signed_envelope, stats: { successes, failures, interrupted, rolled_back, total, independent_successes } };
}

/** Pending and rejected content is never shown: publishing it would turn the catalog into free hosting. */
export async function load_public_revisions(database: Queryable, states: Security_State[]): Promise<Public_Revision[]> {
    const rows = await database.query<Revision_Row & Strategy_Stats>(
        `SELECT r.*, coalesce(c.successes, 0) AS successes, coalesce(c.failures, 0) AS failures, coalesce(c.interrupted, 0) AS interrupted,
                coalesce(c.rolled_back, 0) AS rolled_back, coalesce(c.total, 0) AS total, coalesce(c.independent_successes, 0) AS independent_successes
         FROM strategy_revisions r LEFT JOIN attempt_counters c ON c.dimension = 'revision' AND c.key = r.revision_id
         WHERE r.security_state = ANY($1::text[]) AND r.security_state NOT IN ('pending', 'rejected') ORDER BY r.revision_id`, [states]);
    return rows.map(make_public_revision);
}
