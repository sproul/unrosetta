/** Optional GitHub sign-in and contributor standing, with the real GitHub client against a scripted GitHub. */
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { make_sandbox } from "../../client/test/sandbox.ts";
import { run_cli } from "../../client/src/commands.ts";
import { save_configuration } from "../../client/src/configuration.ts";
import { fetch_account } from "../../client/src/server_client.ts";
import { aggregate_new_events } from "../src/aggregation.ts";
import { make_github } from "../src/github.ts";
import { review_pending_revisions } from "../src/review.ts";
import { sign_approved_revisions } from "../src/signer.ts";
import { empty_database, make_review_services, register, report_attempt, start_test_server, submit } from "./harness.ts";

const SIGNED_IN = { access_token: "gho_test", token_type: "bearer" };
const PENDING = { error: "authorization_pending" };
const DEVICE_CODE_REPLY = { device_code: "secret-device-code", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 0 };
const scripted = { token_replies: [] as object[], device_reply: DEVICE_CODE_REPLY as object, user: { id: 7, login: "octocat" } as object, requests: [] as string[], failing_user_requests: 0 };

const fake_github = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    scripted.requests.push(`${request.url} ${body}`);
    const replies: Record<string, () => object | undefined> = {
        "/login/device/code": () => scripted.device_reply,
        "/login/oauth/access_token": () => scripted.token_replies.shift(),
        "/user": () => (scripted.failing_user_requests-- <= 0 && request.headers.authorization === "Bearer gho_test" ? scripted.user : undefined),
    };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(replies[request.url!]!() ?? {}));
}).listen(0, "127.0.0.1");
await new Promise((resolve) => fake_github.once("listening", resolve));
const github_url = `http://127.0.0.1:${(fake_github.address() as AddressInfo).port}`;
const server = await start_test_server(10_000, make_github("test-client-id", github_url, github_url));
after(async () => { fake_github.closeAllConnections(); fake_github.close(); await server.close(); });

beforeEach(async () => {
    await empty_database(server);
    Object.assign(scripted, { token_replies: [], device_reply: DEVICE_CODE_REPLY, user: { id: 7, login: "octocat" }, requests: [], failing_user_requests: 0 });
});

async function sign_in(token: string, user = { id: 7, login: "octocat" }): Promise<void> {
    Object.assign(scripted, { token_replies: [SIGNED_IN], user });
    await server.request("POST", "/api/v1/sign_in", undefined, token);
    const { body } = await server.request("POST", "/api/v1/sign_in/poll", undefined, token);
    assert.deepEqual(body, { status: "signed_in", login: user.login });
}

async function get_contributor(token: string) {
    return (await server.request("GET", "/api/v1/contributor", undefined, token)).body;
}

async function approve_everything(): Promise<void> {
    await review_pending_revisions(server.database, make_review_services());
    await sign_approved_revisions(server.database, server.keys.private_key_pem);
    await aggregate_new_events(server.database);
}

test("signing in asks for no permissions and never reveals the device code or token", async () => {
    const token = await register(server);
    const started = await server.request("POST", "/api/v1/sign_in", undefined, token);
    assert.deepEqual(started.body, { user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval_seconds: 0, expires_in_seconds: 900 });
    scripted.token_replies = [PENDING, { error: "slow_down" }, SIGNED_IN];
    const replies = [];
    for (let poll = 0; poll < 3; poll++) replies.push((await server.request("POST", "/api/v1/sign_in/poll", undefined, token)).body);
    assert.deepEqual(replies, [{ status: "pending", interval_seconds: 0 }, { status: "pending", interval_seconds: 5 }, { status: "signed_in", login: "octocat" }]);
    assert.ok(scripted.requests.every((request) => !request.includes("scope")));
    const stored = JSON.stringify(await server.database.query("SELECT * FROM contributors, sign_in_requests"));
    assert.equal(stored.includes("gho_test"), false);
    assert.equal((await server.request("POST", "/api/v1/sign_in/poll", undefined, token)).status, 409);
});

test("a refused, expired or broken sign-in links nothing", async () => {
    const token = await register(server);
    for (const reply of [{ error: "access_denied" }, { error: "expired_token" }]) {
        scripted.token_replies = [reply];
        await server.request("POST", "/api/v1/sign_in", undefined, token);
        assert.equal((await server.request("POST", "/api/v1/sign_in/poll", undefined, token)).status, 409);
    }
    Object.assign(scripted, { token_replies: [SIGNED_IN], user: { id: "7; drop", login: "<script>" } });
    await server.request("POST", "/api/v1/sign_in", undefined, token);
    assert.equal((await server.request("POST", "/api/v1/sign_in/poll", undefined, token)).status, 409);
    scripted.device_reply = { error: "device_flow_disabled" };
    assert.equal((await server.request("POST", "/api/v1/sign_in", undefined, token)).status, 502);
    assert.deepEqual(await get_contributor(token), { login: null, level: "none" });
    assert.equal((await server.request("POST", "/api/v1/sign_in")).status, 401);
});

test("standing: none, then contributor, then proven by somebody else; signing in is not needed", async () => {
    const { token, strategy } = await submit(server);
    assert.deepEqual(await get_contributor(token), { login: null, level: "none" });
    await approve_everything();
    assert.deepEqual(await get_contributor(token), { login: null, level: "contributor" });
    await report_attempt(server, await register(server), strategy);
    await aggregate_new_events(server.database);
    assert.deepEqual(await get_contributor(token), { login: null, level: "proven_contributor" });
});

test("a second Mac of the same person shares the credit but proves nothing", async () => {
    const { token, strategy } = await submit(server);
    const second_mac = await register(server);
    await sign_in(token);
    await sign_in(second_mac);
    await report_attempt(server, second_mac, strategy);
    await approve_everything();
    assert.deepEqual(await get_contributor(second_mac), { login: "octocat", level: "contributor" });
});

test("signing out on the second Mac does not turn it into somebody else, even after signing in again", async () => {
    const { token, strategy } = await submit(server);
    const second_mac = await register(server);
    await sign_in(token);
    await sign_in(second_mac);
    await report_attempt(server, second_mac, strategy);
    await approve_everything();
    await server.request("DELETE", "/api/v1/sign_in", undefined, second_mac);
    assert.deepEqual(await get_contributor(token), { login: "octocat", level: "contributor" });
    await server.request("DELETE", "/api/v1/sign_in", undefined, token);
    await sign_in(token);
    assert.deepEqual(await get_contributor(token), { login: "octocat", level: "contributor" });
});

test("signing out cancels a sign-in that is still waiting", async () => {
    const token = await register(server);
    await server.request("POST", "/api/v1/sign_in", undefined, token);
    await server.request("DELETE", "/api/v1/sign_in", undefined, token);
    scripted.token_replies = [SIGNED_IN];
    assert.equal((await server.request("POST", "/api/v1/sign_in/poll", undefined, token)).status, 409);
    assert.equal((await get_contributor(token)).login, null);
});

test("expired sign-ins are cleaned up", async () => {
    await server.request("POST", "/api/v1/sign_in", undefined, await register(server));
    await server.database.query("UPDATE sign_in_requests SET expires_at = now() - interval '1 minute'");
    await server.request("POST", "/api/v1/sign_in", undefined, await register(server));
    assert.equal((await server.database.query("SELECT 1 FROM sign_in_requests")).length, 1);
});

test("a brief failure to look up the user does not lose an approved sign-in", async () => {
    scripted.failing_user_requests = 1;
    await sign_in(await register(server));
});

test("credit never reveals the installation", async () => {
    const { strategy } = await submit(server);
    await approve_everything();
    for (const path of ["strategies", `revisions/${strategy.revision_id}`, "revocations"]) {
        assert.doesNotMatch((await server.request("GET", `/api/v1/${path}`)).text, /installation_id|person/, path);
    }
});

test("the catalog credits the contributor, and signing out removes the name everywhere", async () => {
    const { token, strategy } = await submit(server);
    await sign_in(token);
    await approve_everything();
    const read_credit = async () => (await server.request("GET", "/api/v1/strategies")).body.strategies[0].contributor;
    const path = `/strategies/${strategy.revision_id}`;
    assert.deepEqual(await read_credit(), { login: "octocat", level: "contributor" });
    assert.match((await server.request("GET", path)).text, /octocat/);
    assert.equal((await server.request("DELETE", "/api/v1/sign_in", undefined, token)).status, 200);
    assert.deepEqual(await read_credit(), { login: null, level: "contributor" });
    assert.doesNotMatch((await server.request("GET", path)).text, /octocat/);
    assert.deepEqual(await server.database.query("SELECT * FROM contributors"), []);
});

test("the command line signs in, shows the account and signs out", async () => {
    make_sandbox();
    save_configuration({ server_url: server.url, public_key_pem: server.keys.public_key_pem });
    scripted.token_replies = [PENDING, SIGNED_IN];
    const lines: string[] = [];
    const run = (...argv: string[]) => run_cli(argv, { print: (line) => lines.push(line), confirm: async () => true });
    assert.deepEqual([await run("sign_in"), await run("account"), await run("sign_out"), await run("account")], [0, 0, 0, 0]);
    const output = lines.join("\n");
    assert.match(output, /ABCD-1234/);
    assert.match(output, /github\.com\/login\/device/);
    assert.match(output, /octocat/);
    assert.match(lines.at(-1)!, /[Aa]nonymous/);
});

test("the command line keeps waiting when a poll fails for a moment", async () => {
    make_sandbox();
    save_configuration({ server_url: server.url });
    scripted.token_replies = [{ error: "authorization_pending" }, SIGNED_IN];
    const real_fetch = globalThis.fetch;
    let polls = 0;
    globalThis.fetch = (input, init) => {
        if (String(input).endsWith("/sign_in/poll") && ++polls === 1) return Promise.reject(new TypeError("fetch failed"));
        if (String(input).endsWith("/sign_in/poll") && polls === 2) return Promise.resolve(Response.json({ error: "busy" }, { status: 502 }));
        return real_fetch(input, init);
    };
    try {
        assert.equal(await run_cli(["sign_in"], { print: () => undefined, confirm: async () => true }), 0);
    } finally {
        globalThis.fetch = real_fetch;
    }
});

test("each server keeps its own installation, so switching back still allows signing out", async () => {
    make_sandbox();
    save_configuration({ server_url: server.url });
    await fetch_account();
    save_configuration({ server_url: server.url.replace("127.0.0.1", "localhost") });
    await fetch_account().catch(() => undefined);
    save_configuration({ server_url: server.url });
    await fetch_account();
    const [row] = await server.database.query<{ count: number }>("SELECT count(*)::int AS count FROM installations");
    assert.ok(row!.count <= 2);
});

test("the GitHub check used by the deployment script explains a disabled device flow", async () => {
    await make_github("test-client-id", github_url, github_url).start_device_flow();
    scripted.device_reply = { error: "device_flow_disabled" };
    await assert.rejects(make_github("test-client-id", github_url, github_url).start_device_flow(), /device_flow_disabled/);
});
