/**
 * Who contributed what. A person is one signed-in GitHub user with all of their installations, or
 * one anonymous installation. Signing in is optional and changes nothing but the credit.
 */
import type { Database, Queryable } from "./database.ts";
import type { Github, Github_User } from "./github.ts";
import { Http_Error } from "./http_error.ts";
import type { Public_Revision } from "./revisions.ts";

/** A contributor has an approved strategy; a proven one has a strategy that also worked for somebody else. */
export type Contributor_Level = "contributor" | "none" | "proven_contributor";
export type Contributor = { login: string | null; level: Contributor_Level };
export type Credited_Revision = Public_Revision & { contributor: Contributor };
type Sign_In_Request = { device_code: string; interval_seconds: number };
type Sign_In_Progress = { status: "pending"; interval_seconds: number } | { status: "signed_in"; login: string };

/** GitHub requires this much more patience after each "slow_down". */
const SLOW_DOWN_SECONDS = 5;
const NO_SIGN_IN = "no sign-in is in progress; start again";

/** The level of the person who owns installation "author". */
const LEVEL_SQL = `
    CASE WHEN EXISTS (
        SELECT 1 FROM installations mine
        JOIN strategy_revisions own ON own.contributor_installation_id = mine.installation_id AND own.security_state = 'approved'
        JOIN attempt_states attempt ON attempt.revision_id = own.revision_id AND attempt.outcome = 'success'
        JOIN installations tester ON tester.installation_id = attempt.installation_id AND tester.person_id <> mine.person_id
        WHERE mine.person_id = author.person_id) THEN 'proven_contributor'
    WHEN EXISTS (
        SELECT 1 FROM installations mine
        JOIN strategy_revisions own ON own.contributor_installation_id = mine.installation_id AND own.security_state = 'approved'
        WHERE mine.person_id = author.person_id) THEN 'contributor'
    ELSE 'none' END AS level`;

export async function load_contributor(database: Queryable, installation_id: string): Promise<Contributor> {
    const [contributor] = await database.query<Contributor>(
        `SELECT c.login, ${LEVEL_SQL} FROM installations author LEFT JOIN contributors c USING (github_user_id) WHERE author.installation_id = $1`, [installation_id]);
    return contributor!;
}

/** Only for the few revisions that are about to be shown; the installation behind them stays private. */
export async function credit_revisions(database: Queryable, revisions: Public_Revision[]): Promise<Credited_Revision[]> {
    const rows = await database.query<Contributor & { revision_id: string }>(
        `SELECT r.revision_id, c.login, ${LEVEL_SQL} FROM strategy_revisions r
         JOIN installations author ON author.installation_id = r.contributor_installation_id LEFT JOIN contributors c USING (github_user_id)
         WHERE r.revision_id = ANY($1::text[])`, [revisions.map(({ strategy }) => strategy.revision_id)]);
    const contributors = new Map(rows.map(({ revision_id, login, level }) => [revision_id, { login, level }]));
    return revisions.map((revision) => ({ ...revision, contributor: contributors.get(revision.strategy.revision_id)! }));
}

export async function start_sign_in(database: Queryable, github: Github, installation_id: string) {
    const { device_code, user_code, verification_uri, expires_in, interval } = await github.start_device_flow();
    await database.query("DELETE FROM sign_in_requests WHERE expires_at < now()");
    await database.query(
        `INSERT INTO sign_in_requests (installation_id, device_code, interval_seconds, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))
         ON CONFLICT (installation_id) DO UPDATE SET device_code = excluded.device_code, interval_seconds = excluded.interval_seconds, expires_at = excluded.expires_at`,
        [installation_id, device_code, interval, expires_in]);
    return { user_code, verification_uri, interval_seconds: interval, expires_in_seconds: expires_in };
}

/** Returns whether a sign-in was still waiting. */
async function end_sign_in(database: Queryable, installation_id: string): Promise<boolean> {
    return (await database.query("DELETE FROM sign_in_requests WHERE installation_id = $1 RETURNING installation_id", [installation_id])).length > 0;
}

/** Nothing about a person is kept once none of their installations is signed in. */
async function forget_unlinked_contributors(database: Queryable): Promise<void> {
    await database.query("DELETE FROM contributors c WHERE NOT EXISTS (SELECT 1 FROM installations i WHERE i.github_user_id = c.github_user_id)");
}

/** A new contributor takes over the person of their first Mac, which keeps earlier sign-ins recognizable as the same person. */
async function link_installation(database: Database, installation_id: string, { id, login }: Github_User): Promise<void> {
    await database.transaction(async (transaction) => {
        if (!await end_sign_in(transaction, installation_id)) throw new Http_Error(409, NO_SIGN_IN);
        await transaction.query(
            `INSERT INTO contributors (github_user_id, login, person_id) SELECT $1, $2, person_id FROM installations WHERE installation_id = $3
             ON CONFLICT (github_user_id) DO UPDATE SET login = excluded.login, signed_in_at = now()`, [id, login, installation_id]);
        await transaction.query(
            "UPDATE installations i SET github_user_id = c.github_user_id, person_id = c.person_id FROM contributors c WHERE i.installation_id = $1 AND c.github_user_id = $2", [installation_id, id]);
        await forget_unlinked_contributors(transaction);
    });
}

async function load_sign_in_request(database: Queryable, installation_id: string): Promise<Sign_In_Request> {
    const [request] = await database.query<Sign_In_Request>(
        "SELECT device_code, interval_seconds FROM sign_in_requests WHERE installation_id = $1 AND expires_at > now()", [installation_id]);
    if (!request) throw new Http_Error(409, NO_SIGN_IN);
    return request;
}

export async function continue_sign_in(database: Database, github: Github, installation_id: string): Promise<Sign_In_Progress> {
    const { device_code, interval_seconds } = await load_sign_in_request(database, installation_id);
    const result = await github.poll_device_flow(device_code);
    switch (result.state) {
        case "ended":
            await end_sign_in(database, installation_id);
            throw new Http_Error(409, `GitHub ended the sign-in: ${result.reason}`);
        case "pending":
            return { status: "pending", interval_seconds };
        case "signed_in":
            await link_installation(database, installation_id, result.user);
            return { status: "signed_in", login: result.user.login };
        case "slow_down":
            await database.query("UPDATE sign_in_requests SET interval_seconds = $2 WHERE installation_id = $1", [installation_id, interval_seconds + SLOW_DOWN_SECONDS]);
            return { status: "pending", interval_seconds: interval_seconds + SLOW_DOWN_SECONDS };
    }
}

export async function sign_out(database: Database, installation_id: string): Promise<void> {
    await database.transaction(async (transaction) => {
        await end_sign_in(transaction, installation_id);
        await transaction.query("UPDATE installations SET github_user_id = NULL WHERE installation_id = $1", [installation_id]);
        await forget_unlinked_contributors(transaction);
    });
}
