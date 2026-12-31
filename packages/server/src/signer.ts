/**
 * The signing authority. It runs as its own process with the only copy of the private key, and
 * repeats the integrity and policy checks instead of trusting what others wrote to the database.
 */
import { check_sealed_strategy, describe_error, log_fail, log_ok, open_envelope, sha256_hex, sign_envelope, type Catalog_Entry, type Catalog_Manifest, type Sealed_Strategy } from "@unrosetta/core";
import type { Database, Queryable } from "./database.ts";
import { change_security_state, load_public_revisions, load_reviews, write_audit_entry, type Public_Revision, type Revision_Row } from "./revisions.ts";

const ACTOR = "signer";
const REQUIRED_STAGES = ["policy", "duplicate", "evidence", "source", "ai"];
const DAY_MS = 86_400_000;
const CATALOG_LIFETIME_MS = 7 * DAY_MS;

async function find_signing_problems(database: Queryable, { revision_id, content }: Revision_Row): Promise<string[]> {
    const passed_stages = new Set((await load_reviews(database, revision_id)).filter(({ passed }) => passed).map(({ stage }) => stage));
    return [
        ...(content.revision_id === revision_id ? [] : ["the content belongs to another revision"]),
        ...check_sealed_strategy(content),
        ...REQUIRED_STAGES.filter((stage) => !passed_stages.has(stage)).map((stage) => `review stage ${stage} is missing`),
    ];
}

async function sign_revision(database: Database, revision: Revision_Row, private_key_pem: string): Promise<void> {
    const problems = await find_signing_problems(database, revision);
    if (problems.length > 0) {
        log_fail(`refused to sign ${revision.revision_id}: ${problems.join("; ")}`);
        await change_security_state(database, revision.revision_id, "rejected", ACTOR, problems.join("; "));
        return;
    }
    const envelope = sign_envelope("strategy_revision", revision.content, private_key_pem);
    await database.query("UPDATE strategy_revisions SET signed_envelope = $2::jsonb, security_state = 'approved' WHERE revision_id = $1 AND security_state = 'pending'",
        [revision.revision_id, JSON.stringify(envelope)]);
    const { product } = revision.content;
    await database.query("UPDATE products SET name = $2 WHERE product_id = $1", [product.product_id, product.name]);
    await write_audit_entry(database, ACTOR, "approved", revision.revision_id, null);
    log_ok(`signed revision ${revision.revision_id}`);
}

export async function sign_approved_revisions(database: Database, private_key_pem: string): Promise<void> {
    const revisions = await database.query<Revision_Row>("SELECT * FROM strategy_revisions WHERE security_state = 'pending' AND review_passed");
    for (const revision of revisions) await sign_revision(database, revision, private_key_pem);
}

/** An "approved" row is only a claim; our own signature on the content is the proof. */
function carries_our_signature({ strategy, signed_envelope }: Public_Revision, private_key_pem: string): boolean {
    try {
        const signed = open_envelope<Sealed_Strategy>("strategy_revision", signed_envelope, private_key_pem);
        return sha256_hex(signed) === sha256_hex(strategy);
    } catch (error) {
        log_fail(`left ${strategy.revision_id} out of the catalog: ${describe_error(error)}`);
        return false;
    }
}

async function load_catalog_content(database: Queryable, private_key_pem: string): Promise<Pick<Catalog_Manifest, "entries" | "revoked_revision_ids">> {
    const approved = (await load_public_revisions(database, ["approved"])).filter((revision) => carries_our_signature(revision, private_key_pem));
    const revoked = await load_public_revisions(database, ["revoked"]);
    return {
        entries: approved.map(({ strategy, security_state, maturity, stats }): Catalog_Entry => ({ strategy, security_state, maturity, stats })),
        revoked_revision_ids: revoked.map(({ strategy }) => strategy.revision_id),
    };
}

/** Signs when something changed, and at least daily so that the catalog never expires while we run. */
export async function sign_catalog_if_changed(database: Database, private_key_pem: string): Promise<void> {
    const content = await load_catalog_content(database, private_key_pem);
    const content_sha256 = sha256_hex(content);
    const [latest] = await database.query<{ sequence: number; content_sha256: string; issued_at: Date }>(
        "SELECT sequence, content_sha256, issued_at FROM catalog_manifests ORDER BY sequence DESC LIMIT 1");
    if (latest?.content_sha256 === content_sha256 && Date.now() - latest.issued_at.getTime() < DAY_MS) return;
    const issued_at = new Date();
    const manifest: Catalog_Manifest = {
        ...content, sequence: (latest?.sequence ?? 0) + 1,
        issued_at: issued_at.toISOString(), expires_at: new Date(issued_at.getTime() + CATALOG_LIFETIME_MS).toISOString(),
    };
    await database.query("INSERT INTO catalog_manifests (sequence, content_sha256, envelope, issued_at) VALUES ($1, $2, $3::jsonb, $4)",
        [manifest.sequence, content_sha256, JSON.stringify(sign_envelope("manifest", manifest, private_key_pem)), issued_at]);
    log_ok(`signed catalog ${manifest.sequence} with ${manifest.entries.length} strategies`);
}

export async function load_latest_catalog(database: Queryable): Promise<unknown> {
    const [row] = await database.query<{ envelope: unknown }>("SELECT envelope FROM catalog_manifests ORDER BY sequence DESC LIMIT 1");
    return row?.envelope ?? null;
}
