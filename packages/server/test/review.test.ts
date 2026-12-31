import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { open_envelope, type Catalog_Manifest } from "@unrosetta/core";
import { Unusable_Ai_Reply } from "../src/review.ts";
import { change_security_state } from "../src/revisions.ts";
import { review_pending_revisions } from "../src/review.ts";
import { sign_approved_revisions, sign_catalog_if_changed } from "../src/signer.ts";
import { empty_database, load_strategy, make_review_services, start_test_server, submit, type Test_Server } from "./harness.ts";

let server: Test_Server;
before(async () => { server = await start_test_server(); });
beforeEach(() => empty_database(server));
after(() => server.close());

const get_status = async (revision_id: string) => (await server.request("GET", `/api/v1/submissions/${revision_id}`)).body;
async function publish(): Promise<void> {
    await sign_approved_revisions(server.database, server.keys.private_key_pem);
    await sign_catalog_if_changed(server.database, server.keys.private_key_pem);
}
async function read_manifest(): Promise<Catalog_Manifest> {
    return open_envelope("manifest", (await server.request("GET", "/api/v1/manifest")).body, server.keys.public_key_pem);
}

test("review, separate signing, publication as Beta, then revocation", async () => {
    const { strategy } = await submit(server);
    await review_pending_revisions(server.database, make_review_services());
    assert.equal((await get_status(strategy.revision_id)).security_state, "pending", "review alone must not publish");
    await publish();
    const manifest = await read_manifest();
    assert.deepEqual(manifest.entries.map(({ strategy: { revision_id }, maturity }) => [revision_id, maturity]), [[strategy.revision_id, "beta"]]);
    assert.equal((await server.request("GET", `/api/v1/revisions/${strategy.revision_id}`)).body.security_state, "approved");

    await change_security_state(server.database, strategy.revision_id, "revoked", "test", "malicious");
    await publish();
    const revoked = await read_manifest();
    assert.ok(revoked.sequence > manifest.sequence);
    assert.deepEqual([revoked.entries, revoked.revoked_revision_ids], [[], [strategy.revision_id]]);
    assert.deepEqual((await server.request("GET", "/api/v1/revocations")).body.revocations.map((row: any) => row.reason), ["malicious"]);
});

test("the AI cannot approve what a deterministic check refuses, and its own refusal is final", async () => {
    const first = await submit(server);
    let ai_was_asked = false;
    await review_pending_revisions(server.database, make_review_services({
        verify_source: async () => ["the cask does not exist"],
        review_with_ai: async () => { ai_was_asked = true; return { approved: true, findings: [], reviewer: "ai" }; },
    }));
    assert.equal((await get_status(first.strategy.revision_id)).security_state, "rejected");
    assert.equal(ai_was_asked, false);
    const second = await submit(server, load_strategy("sizeup"));
    await review_pending_revisions(server.database, make_review_services({ review_with_ai: async () => ({ approved: false, findings: ["suspicious"], reviewer: "ai" }) }));
    const status = await get_status(second.strategy.revision_id);
    assert.equal(status.security_state, "rejected");
    assert.match(JSON.stringify(status.reviews), /suspicious/);
});

test("an unavailable reviewer leaves the submission pending and is retried", async () => {
    const { strategy } = await submit(server);
    await review_pending_revisions(server.database, make_review_services({ review_with_ai: async () => { throw new Error("FAIL overloaded"); } }));
    await publish();
    assert.equal((await get_status(strategy.revision_id)).security_state, "pending");
    await server.database.query("UPDATE strategy_revisions SET next_review_at = now()");
    await review_pending_revisions(server.database, make_review_services());
    await publish();
    assert.equal((await get_status(strategy.revision_id)).security_state, "approved");
});

test("a copy of an existing strategy under a new id is a duplicate", async () => {
    await submit(server);
    await review_pending_revisions(server.database, make_review_services());
    const copy = await submit(server, load_strategy("meld", { strategy_id: "0197b3a0-0000-7000-8000-0000000000aa" }));
    await review_pending_revisions(server.database, make_review_services());
    assert.equal((await get_status(copy.strategy.revision_id)).security_state, "rejected");
});

test("the signer refuses content that was altered in the database after review", async () => {
    const { strategy } = await submit(server);
    await review_pending_revisions(server.database, make_review_services());
    await server.database.query("UPDATE strategy_revisions SET content = jsonb_set(content, '{version_expression}', '\"*\"')");
    await publish();
    assert.notEqual((await get_status(strategy.revision_id)).security_state, "approved");
    assert.deepEqual((await read_manifest()).entries, []);
});

test("an unchanged catalog is not signed again", async () => {
    await publish();
    const { sequence } = await read_manifest();
    await publish();
    assert.equal((await read_manifest()).sequence, sequence);
});

test("rows marked approved without the signer's signature never enter the catalog", async () => {
    const { strategy } = await submit(server);
    await server.database.query("UPDATE strategy_revisions SET review_passed = true, signed_envelope = '{}', security_state = 'approved'");
    await publish();
    assert.deepEqual((await read_manifest()).entries, []);
    assert.equal((await get_status(strategy.revision_id)).reviews.length, 0);
});

test("every AI call counts toward the daily limit, and an unreviewable strategy is rejected in the end", async () => {
    const { strategy } = await submit(server);
    let calls = 0;
    const services = make_review_services({ review_with_ai: async () => { calls++; throw new Unusable_Ai_Reply("refusal"); } });
    for (let run = 0; run < 5; run++) {
        await server.database.query("UPDATE strategy_revisions SET next_review_at = now()");
        await review_pending_revisions(server.database, services);
    }
    assert.equal(calls, 3);
    assert.equal((await get_status(strategy.revision_id)).security_state, "rejected");
    const [row] = await server.database.query<{ count: number }>("SELECT count(*)::int AS count FROM ai_review_calls");
    assert.equal(row!.count, 3);
});

test("a rejected submission cannot choose the public name of a product", async () => {
    await submit(server, load_strategy("meld", { product: { product_id: "bundle:org.gnome.meld", name: "Get Meld at evil" } }));
    await review_pending_revisions(server.database, make_review_services({ review_with_ai: async () => ({ approved: false, findings: [], reviewer: "ai" }) }));
    await submit(server, load_strategy("meld", { strategy_id: "0197b3a0-0000-7000-8000-0000000000bb" }));
    await review_pending_revisions(server.database, make_review_services());
    await publish();
    assert.equal((await server.request("GET", "/api/v1/products?search=meld")).body.products[0].name, "Meld");
});
