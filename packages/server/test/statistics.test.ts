import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { make_completion } from "../../core/test/attempt_fixtures.ts";
import { aggregate_new_events, rebuild_statistics } from "../src/aggregation.ts";
import { update_maturity } from "../src/maturity.ts";
import { review_pending_revisions } from "../src/review.ts";
import { sign_approved_revisions } from "../src/signer.ts";
import { empty_database, FAILED, load_strategy, make_review_services, register, report_attempt, start_test_server, submit, type Test_Server } from "./harness.ts";

let server: Test_Server;
before(async () => { server = await start_test_server(); });
beforeEach(() => empty_database(server));
after(() => server.close());

const CRITERIA = { successful_migrations: 3, independent_installations: 3, success_rate: 0.75, demotion_success_rate: 0.6, quarantine_success_rate: 0.3, minimum_sample: 4 };

async function read_counters(): Promise<Record<string, unknown>[]> {
    return server.database.query("SELECT * FROM attempt_counters ORDER BY dimension, key");
}
async function get_counts(dimension: string, key: string): Promise<any> {
    return (await read_counters()).find((row) => row.dimension === dimension && row.key === key);
}

test("counts by every dimension; repeats and re-aggregation change nothing", async () => {
    const strategy = load_strategy();
    const token = await register(server);
    await report_attempt(server, token, strategy);
    await report_attempt(server, token, strategy);
    await report_attempt(server, await register(server), strategy, FAILED);
    await aggregate_new_events(server.database);
    const once = await read_counters();
    await aggregate_new_events(server.database);
    assert.deepEqual(await read_counters(), once);
    const counts = await get_counts("revision", strategy.revision_id);
    assert.deepEqual([counts.total, counts.successes, counts.failures, counts.independent_successes], [3, 2, 1, 1]);
    for (const [dimension, key] of [["strategy", strategy.strategy_id], ["source", "bundle:org.gnome.meld@3.21.0.osx3"], ["macos", "27.2.1"], ["category", "native_upgrade"], ["ai_model", "claude-opus-5-6"]]) {
        assert.equal((await get_counts(dimension!, key!)).total, 3, dimension);
    }
    assert.equal((await get_counts("destination", "bundle:org.gnome.meld@3.22.3")).total, 2);
});

test("a late correction replaces the earlier outcome", async () => {
    const strategy = load_strategy();
    const token = await register(server);
    const attempt_id = await report_attempt(server, token, strategy, FAILED);
    await aggregate_new_events(server.database);
    await server.request("PUT", `/api/v1/attempts/${attempt_id}/completion`, make_completion(), token);
    await aggregate_new_events(server.database);
    const counts = await get_counts("revision", strategy.revision_id);
    assert.deepEqual([counts.total, counts.successes, counts.failures], [1, 1, 0]);
});

test("composite parents are counted apart from their constituents", async () => {
    const strategy = load_strategy("homebrew_wget");
    const token = await register(server);
    const parent = await report_attempt(server, token, strategy, { start: { attempt_role: "composite_parent", category: "homebrew_composite", revision_id: null, strategy_id: null } });
    await report_attempt(server, token, strategy, { start: { attempt_role: "constituent", parent_attempt_id: parent } });
    await aggregate_new_events(server.database);
    assert.equal((await get_counts("category", "native_package_replacement")).total, 1);
    assert.equal(await get_counts("category", "homebrew_composite"), undefined);
    assert.equal((await get_counts("composite_parent", "homebrew_composite")).total, 1);
    assert.equal((await get_counts("macos", "27.2.1")).total, 1);
});

test("a full rebuild reproduces the incremental result, and a failed batch leaves no trace", async () => {
    const strategy = load_strategy();
    for (let index = 0; index < 3; index++) await report_attempt(server, await register(server), strategy, index === 0 ? FAILED : {});
    await aggregate_new_events(server.database, 2);
    const incremental = await read_counters();
    await rebuild_statistics(server.database);
    assert.deepEqual(await read_counters(), incremental);
    await report_attempt(server, await register(server), strategy);
    await server.database.query("ALTER TABLE aggregation_checkpoint ADD CONSTRAINT simulated_crash CHECK (last_event_id < 7)");
    await assert.rejects(aggregate_new_events(server.database));
    assert.deepEqual(await read_counters(), incremental);
    await server.database.query("ALTER TABLE aggregation_checkpoint DROP CONSTRAINT simulated_crash");
    await aggregate_new_events(server.database);
    assert.equal((await get_counts("revision", strategy.revision_id)).total, 4);
});

test("attempt events are append-only", async () => {
    await report_attempt(server, await register(server), load_strategy());
    await assert.rejects(server.database.query("DELETE FROM attempt_events"));
    await assert.rejects(server.database.query("UPDATE attempt_events SET payload = '{}'"));
});

async function publish_strategy() {
    const submission = await submit(server);
    await review_pending_revisions(server.database, make_review_services());
    await sign_approved_revisions(server.database, server.keys.private_key_pem);
    return submission;
}
async function get_state(): Promise<{ security_state: string; maturity: string }> {
    await aggregate_new_events(server.database);
    await update_maturity(server.database, CRITERIA);
    const [row] = await server.database.query<{ security_state: string; maturity: string }>("SELECT security_state, maturity FROM strategy_revisions");
    return row!;
}

test("promotion needs independent installations: one busy installation is not enough", async () => {
    const { strategy, token } = await publish_strategy();
    for (let index = 0; index < 5; index++) await report_attempt(server, token, strategy);
    assert.equal((await get_state()).maturity, "beta");
    for (let index = 0; index < 2; index++) await report_attempt(server, await register(server), strategy);
    assert.equal((await get_state()).maturity, "ga");
});

test("evidence of failure demotes, then quarantines; one installation cannot do that alone", async () => {
    const { strategy } = await publish_strategy();
    for (let index = 0; index < 2; index++) await report_attempt(server, await register(server), strategy);
    assert.equal((await get_state()).maturity, "ga");
    const vandal = await register(server);
    for (let index = 0; index < 20; index++) await report_attempt(server, vandal, strategy, FAILED);
    assert.equal((await get_state()).maturity, "ga");
    for (let index = 0; index < 2; index++) await report_attempt(server, await register(server), strategy, FAILED);
    assert.deepEqual(await get_state(), { security_state: "approved", maturity: "beta" });
    for (let index = 0; index < 6; index++) await report_attempt(server, await register(server), strategy, FAILED);
    assert.equal((await get_state()).security_state, "quarantined");
});

test("unpublished local discoveries are recorded and join their revision once it is published", async () => {
    const strategy = load_strategy();
    await report_attempt(server, await register(server), strategy, { start: { attempt_id: randomUUID() } });
    await publish_strategy();
    await aggregate_new_events(server.database);
    assert.equal((await get_counts("revision", strategy.revision_id)).total, 2);
});
