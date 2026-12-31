/**
 * Automatic review. Cheap deterministic stages run first; the AI is asked only about strategies that
 * passed all of them, and can only add a refusal. A pass here does not publish: the signer does that.
 */
import { check_sealed_strategy, describe_error, log_fail, log_ok, type Distribution_Source, type Sealed_Strategy } from "@unrosetta/core";
import { find_evidence_problems } from "./attempts.ts";
import type { Database } from "./database.ts";
import { change_security_state, find_duplicate, type Revision_Row } from "./revisions.ts";

export type Ai_Verdict = { approved: boolean; findings: string[]; reviewer: string };
export type Review_Services = {
    /** Returns problems; throws when the upstream cannot be reached. */
    verify_source: (source: Distribution_Source, strategy: Sealed_Strategy) => Promise<string[]>;
    review_with_ai: (strategy: Sealed_Strategy) => Promise<Ai_Verdict>;
};
/** The AI answered, but with a refusal or something unreadable. Unlike an outage, waiting will not fix that. */
export class Unusable_Ai_Reply extends Error {}

type Stage_Result = { stage: string; findings: string[]; passed: boolean; reviewer: string };
type Stage = { stage: string; run: () => Promise<Omit<Stage_Result, "stage">> };

const ACTOR = "review-worker";
const REVIEWS_PER_RUN = 20;
/** Caps the AI bill however many installations submit. */
const DAILY_AI_REVIEWS = 300;
const UNUSABLE_REPLIES_BEFORE_REJECTION = 3;

function make_check_stage(stage: string, find_problems: () => Promise<string[]> | string[]): Stage {
    return {
        stage,
        run: async () => {
            const findings = await find_problems();
            return { findings, passed: findings.length === 0, reviewer: "deterministic" };
        },
    };
}

async function verify_all_sources(strategy: Sealed_Strategy, services: Review_Services): Promise<string[]> {
    const problems = await Promise.all(strategy.sources.map((source) => services.verify_source(source, strategy)));
    return problems.flat();
}

async function describe_duplicate(database: Database, revision: Revision_Row): Promise<string[]> {
    const duplicate = await find_duplicate(database, revision);
    return duplicate ? [`does the same as revision ${duplicate}`] : [];
}

async function record_ai_call(database: Database, revision_id: string): Promise<string> {
    const [row] = await database.query<{ call_id: string }>("INSERT INTO ai_review_calls (revision_id) VALUES ($1) RETURNING call_id::text AS call_id", [revision_id]);
    return row!.call_id;
}

async function record_unusable_reply(database: Database, revision_id: string, call_id: string): Promise<number> {
    await database.query("UPDATE ai_review_calls SET unusable_reply = true WHERE call_id = $1", [call_id]);
    const [row] = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM ai_review_calls WHERE revision_id = $1 AND unusable_reply", [revision_id]);
    return row!.count;
}

async function ask_ai(database: Database, strategy: Sealed_Strategy, services: Review_Services): Promise<Omit<Stage_Result, "stage">> {
    const call_id = await record_ai_call(database, strategy.revision_id);
    try {
        const { approved, findings, reviewer } = await services.review_with_ai(strategy);
        return { passed: approved, findings, reviewer };
    } catch (error) {
        if (!(error instanceof Unusable_Ai_Reply)) throw error;
        const unusable_replies = await record_unusable_reply(database, strategy.revision_id, call_id);
        if (unusable_replies < UNUSABLE_REPLIES_BEFORE_REJECTION) throw error;
        return { passed: false, findings: ["the AI reviewer repeatedly could not review this strategy"], reviewer: "deterministic" };
    }
}

function list_stages(database: Database, revision: Revision_Row, services: Review_Services): Stage[] {
    const { content, evidence_attempt_id, contributor_installation_id } = revision;
    return [
        make_check_stage("policy", () => check_sealed_strategy(content)),
        make_check_stage("duplicate", () => describe_duplicate(database, revision)),
        make_check_stage("evidence", () => find_evidence_problems(database, content, evidence_attempt_id, contributor_installation_id)),
        make_check_stage("source", () => verify_all_sources(content, services)),
        { stage: "ai", run: () => ask_ai(database, content, services) },
    ];
}

async function save_stage_result(database: Database, revision_id: string, { stage, passed, findings, reviewer }: Stage_Result): Promise<void> {
    await database.query("INSERT INTO review_records (revision_id, stage, passed, findings, reviewer) VALUES ($1, $2, $3, $4::jsonb, $5)",
        [revision_id, stage, passed, JSON.stringify(findings), reviewer]);
}

async function review_revision(database: Database, revision: Revision_Row, services: Review_Services): Promise<void> {
    for (const { stage, run } of list_stages(database, revision, services)) {
        const result = { stage, ...(await run()) };
        await save_stage_result(database, revision.revision_id, result);
        if (!result.passed) {
            await change_security_state(database, revision.revision_id, "rejected", ACTOR, `${stage}: ${result.findings.join("; ") || "not approved"}`);
            log_ok(`rejected ${revision.revision_id} at stage ${stage}`);
            return;
        }
    }
    await database.query("UPDATE strategy_revisions SET review_passed = true WHERE revision_id = $1", [revision.revision_id]);
    log_ok(`review passed for ${revision.revision_id}`);
}

/** Fails closed: without a complete review the submission simply stays pending. */
async function postpone_review(database: Database, revision_id: string, error: unknown): Promise<void> {
    log_fail(`review of ${revision_id} will be retried: ${describe_error(error)}`);
    await database.query(
        `UPDATE strategy_revisions SET failed_review_runs = failed_review_runs + 1,
             next_review_at = now() + make_interval(mins => least(power(2, failed_review_runs), 1440)::int) WHERE revision_id = $1`, [revision_id]);
}

async function count_ai_reviews_today(database: Database): Promise<number> {
    const [row] = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM ai_review_calls WHERE called_at > now() - interval '1 day'");
    return row!.count;
}

export async function review_pending_revisions(database: Database, services: Review_Services): Promise<void> {
    const remaining_today = DAILY_AI_REVIEWS - await count_ai_reviews_today(database);
    const revisions = await database.query<Revision_Row>(
        "SELECT * FROM strategy_revisions WHERE security_state = 'pending' AND NOT review_passed AND next_review_at <= now() ORDER BY submitted_at LIMIT $1",
        [Math.max(0, Math.min(REVIEWS_PER_RUN, remaining_today))]);
    for (const revision of revisions) {
        try {
            await review_revision(database, revision, services);
        } catch (error) {
            await postpone_review(database, revision.revision_id, error);
        }
    }
}
