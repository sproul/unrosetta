import { test } from "node:test";
import assert from "node:assert/strict";
import { generate_signing_key_pair, sign_envelope, type Catalog_Entry, type Catalog_Manifest } from "@unrosetta/core";
import { accept_catalog_envelope, load_trusted_catalog } from "../src/catalog_cache.ts";
import { save_configuration } from "../src/configuration.ts";
import { build_discovery_arguments, build_discovery_prompt, find_discovery_obstacle, interpret_discovery_result } from "../src/discovery.ts";
import { plan_resolution } from "../src/resolver.ts";
import { write_json_atomically } from "../src/file_system.ts";
import { state_path } from "../src/layout.ts";
import { make_plans } from "../src/overview.ts";
import { make_sandbox } from "./sandbox.ts";
import { find_scanned_item, load_strategy, make_catalog_entry } from "./strategies.ts";

const keys = generate_signing_key_pair();

function make_meld_item() {
    const sandbox = make_sandbox();
    sandbox.write("native/bin/brew", "");
    sandbox.write_app("Applications/Meld.app", { bundle_id: "org.gnome.meld", version: "3.21.0.osx3", architectures: ["x86_64"] });
    save_configuration({ server_url: "https://catalog.example", public_key_pem: keys.public_key_pem, allow_beta: true });
    return find_scanned_item("bundle:org.gnome.meld");
}
function make_manifest(entries: Catalog_Entry[], overrides: Partial<Catalog_Manifest> = {}): Catalog_Manifest {
    return { sequence: 1, issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), entries, revoked_revision_ids: [], ...overrides };
}
const accept = (manifest: Catalog_Manifest, key = keys) => accept_catalog_envelope(sign_envelope("manifest", manifest, key.private_key_pem));

test("a signed catalog is accepted, cached and usable offline", () => {
    make_meld_item();
    const entry = make_catalog_entry(load_strategy("meld"));
    accept(make_manifest([entry]));
    assert.deepEqual(load_trusted_catalog(), [entry]);
});

test("the catalog fails closed: wrong key, replay, expiry, revocation, tampering", () => {
    make_meld_item();
    const entry = make_catalog_entry(load_strategy("meld"));
    assert.throws(() => accept(make_manifest([entry]), generate_signing_key_pair()), /FAIL .*signature/);
    accept(make_manifest([entry], { sequence: 5 }));
    assert.throws(() => accept(make_manifest([entry], { sequence: 4 })), /FAIL .*older/);
    accept(make_manifest([entry], { sequence: 6, revoked_revision_ids: [entry.strategy.revision_id] }));
    assert.deepEqual(load_trusted_catalog(), []);
    accept(make_manifest([{ ...entry, strategy: { ...entry.strategy, version_expression: "*" } }], { sequence: 7 }));
    assert.deepEqual(load_trusted_catalog(), []);
    accept(make_manifest([{ ...entry, security_state: "quarantined" }], { sequence: 8 }));
    assert.deepEqual(load_trusted_catalog(), []);
    assert.throws(() => accept(make_manifest([entry], { sequence: 9, expires_at: "2020-01-01T00:00:00Z" })), /FAIL .*expired/);
});

test("no cached catalog means no strategies, not an error", () => {
    make_sandbox();
    assert.deepEqual(load_trusted_catalog(), []);
});

test("the plan picks the best executable strategy and explains what blocks it", () => {
    const item = make_meld_item();
    const admin = make_catalog_entry(load_strategy("meld", { privileges: "admin", version_expression: "3.21.0.osx3" }));
    const user = make_catalog_entry(load_strategy("meld"));
    assert.equal(plan_resolution(item, [admin, user]).strategy!.revision_id, user.strategy.revision_id);
    const blocked = plan_resolution(item, [admin]);
    assert.match(blocked.blockers.join(), /administrator/);
    assert.equal(plan_resolution(item, []).strategy, null);
});

test("beta strategies can be turned off", () => {
    const item = make_meld_item();
    const beta = make_catalog_entry(load_strategy("meld"), { maturity: "beta" });
    assert.deepEqual(plan_resolution(item, [beta]).blockers, []);
    save_configuration({ allow_beta: false });
    assert.match(plan_resolution(item, [beta]).blockers.join(), /Beta/);
});

test("the server address must use https unless it is this computer", () => {
    make_sandbox();
    assert.throws(() => save_configuration({ server_url: "http://catalog.example" }), /FAIL/);
    save_configuration({ server_url: "http://127.0.0.1:3000" });
});

test("discovery tells Claude about the product but nothing about the user", () => {
    const item = { ...make_meld_item(), path: "/Users/alice/private/Meld.app" };
    const prompt = build_discovery_prompt(item, "27.2.1");
    assert.match(prompt, /org\.gnome\.meld/);
    assert.doesNotMatch(prompt, /alice|\/Users/);
});

test("discovery runs Claude Code with web tools only and no settings, memory or MCP servers", () => {
    const flags = build_discovery_arguments();
    for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config", "--no-session-persistence", "--json-schema", "--max-budget-usd"]) {
        assert.ok(flags.includes(flag), flag);
    }
    assert.equal(flags[flags.indexOf("--tools") + 1], "WebSearch,WebFetch");
    assert.ok(!flags.some((flag) => /dangerously|bypass/.test(flag)));
});

function make_discovery_output(changes: object = {}): string {
    const { schema_version, strategy_id, created_at, authorship, product, revision_id, ...draft } = load_strategy("meld");
    const result = { type: "result", is_error: false, structured_output: { ...draft, ...changes }, modelUsage: { "claude-haiku-5-5": { outputTokens: 9000 }, "claude-opus-5-6": { outputTokens: 900 } } };
    return [{ type: "system", subtype: "init", model: "claude-opus-5-6", claude_code_version: "2.1.358" }, { type: "assistant" }, result].map((event) => JSON.stringify(event)).join("\n");
}

test("a discovered draft is credited to the session model, not to a busier helper model", () => {
    const strategy = interpret_discovery_result(make_discovery_output(), make_meld_item());
    assert.equal(strategy.authorship.model_id, "claude-opus-5-6");
    assert.equal(strategy.authorship.tool_version, "2.1.358");
    assert.equal(strategy.product.product_id, "bundle:org.gnome.meld");
});

test("a discovered draft that breaks policy, misses the version, or is not JSON is refused", () => {
    const item = make_meld_item();
    assert.throws(() => interpret_discovery_result(make_discovery_output({ preserve: [".ssh"] }), item), /FAIL .*settings path/);
    assert.throws(() => interpret_discovery_result(make_discovery_output({ version_expression: "1.*" }), item), /FAIL .*does not match/);
    assert.throws(() => interpret_discovery_result("oops", item), /FAIL/);
    assert.throws(() => interpret_discovery_result('{"type":"result","is_error":true,"result":"limit"}', item), /FAIL .*limit/);
});

test("an expired cache offers nothing but does not stop the client", () => {
    make_meld_item();
    const expired = make_manifest([make_catalog_entry(load_strategy("meld"))], { expires_at: "2020-01-01T00:00:00Z" });
    write_json_atomically(state_path("catalog.json"), sign_envelope("manifest", expired, keys.private_key_pem));
    assert.deepEqual(load_trusted_catalog(), []);
});

test("changing the server or key starts over; saving the same values does not", () => {
    make_meld_item();
    accept(make_manifest([], { sequence: 40 }));
    save_configuration({ server_url: "https://catalog.example" });
    assert.throws(() => accept(make_manifest([], { sequence: 3 })), /older/);
    const other = generate_signing_key_pair();
    save_configuration({ server_url: "https://other.example", public_key_pem: other.public_key_pem });
    assert.deepEqual(load_trusted_catalog(), []);
    accept(make_manifest([], { sequence: 3 }), other);
});

function save_local(strategy: ReturnType<typeof load_strategy>): void {
    write_json_atomically(state_path("strategies", `${strategy.revision_id}.json`), strategy);
}
const NO_SOLUTION = { category: "no_solution", destinations: [], sources: [], operations: [], preserve: [], postconditions: [], rollback: "none" };

test("local strategies are ranked: a workable one beats no_solution, and revoked ones are gone", () => {
    const item = make_meld_item();
    const workable = load_strategy("meld");
    save_local(workable);
    for (let day = 1; day <= 6; day++) save_local(load_strategy("meld", { ...NO_SOLUTION, created_at: `2027-01-0${day}T00:00:00Z` }));
    assert.equal(make_plans([item])[0]!.strategy!.revision_id, workable.revision_id);
    accept(make_manifest([], { revoked_revision_ids: [workable.revision_id] }));
    const [plan] = make_plans([item]);
    assert.equal(plan!.strategy!.category, "no_solution");
    assert.equal(plan!.can_discover, true);
});

test("discovery that is bound to be refused is not started", () => {
    const item = make_meld_item();
    assert.equal(find_discovery_obstacle(item), null);
    assert.match(find_discovery_obstacle({ ...item, version: null })!, /version/);
    assert.match(find_discovery_obstacle({ ...item, installation_method: null })!, /kind/);
});
