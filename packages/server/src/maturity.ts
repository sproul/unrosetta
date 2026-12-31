/**
 * Promotion, demotion and strategy quarantine from observed results. Each installation has one vote
 * per revision, so that a single busy or hostile installation cannot decide the outcome.
 */
import { log_ok, type Maturity } from "@unrosetta/core";
import type { Database } from "./database.ts";
import { change_security_state, write_audit_entry } from "./revisions.ts";

export type Maturity_Criteria = {
    successful_migrations: number;
    independent_installations: number;
    success_rate: number;
    demotion_success_rate: number;
    quarantine_success_rate: number;
    /** Demotion and quarantine wait for this many installations. */
    minimum_sample: number;
};
type Revision_Evidence = { revision_id: string; maturity: Maturity; successes: number; succeeded: number; failed: number };

const ACTOR = "maturity-worker";
/** Outcomes that say something about the user's Mac or choices rather than about the strategy. */
const NEUTRAL_CLASSIFICATIONS = ["interrupted", "needs_admin", "precondition_failed", "user_declined"];

/** The contributor's own runs count at most once among the successes. */
async function load_evidence(database: Database): Promise<Revision_Evidence[]> {
    return database.query<Revision_Evidence>(
        `WITH votes AS (
             SELECT s.revision_id, s.installation_id, count(*) FILTER (WHERE s.outcome = 'success') AS successes,
                    bool_or(s.outcome IN ('failure', 'rolled_back') AND s.failure_classification <> ALL($1::text[])) AS has_failed
             FROM attempt_states s WHERE s.outcome IS NOT NULL AND s.start->>'attempt_role' <> 'composite_parent' GROUP BY s.revision_id, s.installation_id)
         SELECT r.revision_id, r.maturity,
                coalesce(sum(CASE WHEN v.installation_id = r.contributor_installation_id THEN least(v.successes, 1) ELSE v.successes END), 0)::int AS successes,
                count(*) FILTER (WHERE v.successes > 0)::int AS succeeded,
                count(*) FILTER (WHERE v.successes = 0 AND v.has_failed)::int AS failed
         FROM strategy_revisions r JOIN votes v USING (revision_id) WHERE r.security_state = 'approved' GROUP BY r.revision_id, r.maturity`,
        [NEUTRAL_CLASSIFICATIONS]);
}

function get_success_rate({ succeeded, failed }: Revision_Evidence): number {
    return succeeded + failed === 0 ? 0 : succeeded / (succeeded + failed);
}

function qualifies_for_ga(evidence: Revision_Evidence, criteria: Maturity_Criteria): boolean {
    return evidence.successes >= criteria.successful_migrations && evidence.succeeded >= criteria.independent_installations
        && get_success_rate(evidence) >= criteria.success_rate;
}

async function set_maturity(database: Database, { revision_id }: Revision_Evidence, maturity: Maturity, detail: string): Promise<void> {
    await database.query("UPDATE strategy_revisions SET maturity = $2 WHERE revision_id = $1", [revision_id, maturity]);
    await write_audit_entry(database, ACTOR, `maturity ${maturity}`, revision_id, detail);
    log_ok(`revision ${revision_id} is now ${maturity}: ${detail}`);
}

async function judge_revision(database: Database, evidence: Revision_Evidence, criteria: Maturity_Criteria): Promise<void> {
    const rate = get_success_rate(evidence);
    const detail = `${evidence.succeeded} installations succeeded, ${evidence.failed} failed`;
    const has_sample = evidence.succeeded + evidence.failed >= criteria.minimum_sample;
    if (has_sample && rate < criteria.quarantine_success_rate) {
        await change_security_state(database, evidence.revision_id, "quarantined", ACTOR, detail);
    } else if (evidence.maturity === "ga" && has_sample && rate < criteria.demotion_success_rate) {
        await set_maturity(database, evidence, "beta", detail);
    } else if (evidence.maturity === "beta" && qualifies_for_ga(evidence, criteria)) {
        await set_maturity(database, evidence, "ga", detail);
    }
}

export async function update_maturity(database: Database, criteria: Maturity_Criteria): Promise<void> {
    for (const evidence of await load_evidence(database)) await judge_revision(database, evidence, criteria);
}
