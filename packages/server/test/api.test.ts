import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { make_completion, make_start } from "../../core/test/attempt_fixtures.ts";
import { load_strategy, register, report_attempt, start_test_server, submit, type Test_Server } from "./harness.ts";

let server: Test_Server;
before(async () => { server = await start_test_server(); });
after(() => server.close());

test("writes need a valid token; reads do not", async () => {
    const paths: [string, string][] = [["POST", "/api/v1/submissions"], ["PUT", `/api/v1/attempts/${randomUUID()}/start`], ["POST", "/api/v1/reservations"]];
    for (const [method, path] of paths) {
        assert.equal((await server.request(method, path, {})).status, 401);
        assert.equal((await server.request(method, path, {}, "forged")).status, 401);
    }
    assert.equal((await server.request("GET", "/api/v1/strategies")).status, 200);
});

test("attempt reports are idempotent, and owned by the installation that made them", async () => {
    const [token, other] = [await register(server), await register(server)];
    const start = make_start();
    const path = `/api/v1/attempts/${start.attempt_id}`;
    assert.equal((await server.request("PUT", `${path}/completion`, make_completion(), token)).status, 409);
    for (let repeat = 0; repeat < 3; repeat++) assert.equal((await server.request("PUT", `${path}/start`, start, token)).status, 200);
    assert.equal((await server.request("PUT", `${path}/start`, start, other)).status, 403);
    assert.equal((await server.request("PUT", `${path}/completion`, make_completion(), other)).status, 403);
    assert.equal((await server.request("PUT", `${path}/completion`, make_completion(), token)).status, 200);
    const [{ count }] = await server.database.query<{ count: number }>("SELECT count(*)::int AS count FROM attempt_events WHERE attempt_id = $1", [start.attempt_id]) as [{ count: number }];
    assert.equal(count, 2);
});

test("a start cannot be rewritten and its id must match the address", async () => {
    const token = await register(server);
    const start = make_start();
    await server.request("PUT", `/api/v1/attempts/${start.attempt_id}/start`, start, token);
    const rewritten = { ...start, macos_version: "26.0" };
    assert.equal((await server.request("PUT", `/api/v1/attempts/${start.attempt_id}/start`, rewritten, token)).status, 409);
    assert.equal((await server.request("PUT", `/api/v1/attempts/${randomUUID()}/start`, start, token)).status, 400);
});

test("malformed, oversized and private input is refused without a stack trace", async () => {
    const token = await register(server);
    const leaky = make_start({ source: { product_id: "bundle:x", name: "/Users/alice/X", version: null } });
    const cases: [unknown, number][] = [["{", 400], [{}, 400], [[], 400], ["x".repeat(400_000), 413], [leaky, 400]];
    for (const [body, status] of cases) {
        const response = await server.request("PUT", `/api/v1/attempts/${leaky.attempt_id}/start`, body, token);
        assert.equal(response.status, status);
        assert.doesNotMatch(response.text, /node_modules|\.ts:/);
    }
});

test("submissions need this installation's own successful attempt with the same revision", async () => {
    const strategy = load_strategy();
    const [token, other] = [await register(server), await register(server)];
    const submit_with = (evidence_attempt_id: string) => server.request("POST", "/api/v1/submissions", { strategy, evidence_attempt_id }, token);
    assert.equal((await submit_with(randomUUID())).status, 422);
    assert.equal((await submit_with(await report_attempt(server, other, strategy))).status, 422);
    assert.equal((await submit_with(await report_attempt(server, token, load_strategy("emacs")))).status, 422);
});

test("policy violations are refused at the door; a valid submission is pending and not public", async () => {
    const bad = await submit(server, load_strategy("meld", { preserve: [".ssh"] }));
    assert.equal(bad.status, 422);
    const good = await submit(server);
    assert.equal(good.status, 202);
    const { revision_id } = good.strategy;
    assert.equal((await server.request("GET", `/api/v1/submissions/${revision_id}`)).body.security_state, "pending");
    assert.equal((await server.request("GET", `/api/v1/revisions/${revision_id}`)).status, 404);
    assert.deepEqual((await server.request("GET", "/api/v1/strategies")).body.strategies, []);
});

test("another contributor cannot publish a revision of someone else's strategy", async () => {
    await submit(server, load_strategy("sizeup"));
    const hijack = await submit(server, load_strategy("sizeup", { limitations: ["Changed by someone else."] }));
    assert.equal(hijack.status, 409);
});

test("discovery reservations exclude others until they expire", async () => {
    const [token, other] = [await register(server), await register(server)];
    const product = { product_id: "bundle:x.y", version: "1.0" };
    assert.equal((await server.request("POST", "/api/v1/reservations", product, token)).status, 201);
    assert.equal((await server.request("POST", "/api/v1/reservations", product, token)).status, 201);
    assert.equal((await server.request("POST", "/api/v1/reservations", product, other)).status, 409);
    await server.database.query("UPDATE discovery_reservations SET expires_at = now() - interval '1 minute'");
    assert.equal((await server.request("POST", "/api/v1/reservations", product, other)).status, 201);
});

test("write requests are rate limited", async () => {
    const limited = await start_test_server(2);
    const statuses = [];
    for (let index = 0; index < 3; index++) statuses.push((await limited.request("POST", "/api/v1/installations")).status);
    await limited.close();
    assert.deepEqual(statuses, [201, 201, 429]);
});
