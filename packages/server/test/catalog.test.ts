import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { aggregate_new_events } from "../src/aggregation.ts";
import { review_pending_revisions } from "../src/review.ts";
import { sign_approved_revisions } from "../src/signer.ts";
import { load_strategy, make_review_services, start_test_server, submit, type Test_Server } from "./harness.ts";

let server: Test_Server;
const hostile_name = "<script>alert(1)</script>";
before(async () => {
    server = await start_test_server();
    for (const name of ["meld", "sizeup", "emacs"]) await submit(server, load_strategy(name));
    await submit(server, load_strategy("homebrew_wget", { product: { product_id: "brew:formula/wget", name: hostile_name } }));
    await review_pending_revisions(server.database, make_review_services());
    await sign_approved_revisions(server.database, server.keys.private_key_pem);
    await aggregate_new_events(server.database);
});
after(() => server.close());

async function list_names(query: string): Promise<string[]> {
    const { body } = await server.request("GET", `/api/v1/strategies?${query}`);
    return body.strategies.map((entry: any) => entry.strategy.product.name);
}

test("search, filters, version matching, sorting and paging", async () => {
    assert.equal((await list_names("")).length, 4);
    assert.deepEqual(await list_names("search=meld"), ["Meld"]);
    assert.deepEqual(await list_names("search=irradiatedsoftware"), ["SizeUp"]);
    assert.deepEqual(await list_names("version=26.3"), ["Emacs"]);
    assert.deepEqual(await list_names("version_expression=3.21.*"), ["Meld"]);
    assert.deepEqual(await list_names("category=alternative_product"), ["SizeUp"]);
    assert.deepEqual(await list_names("maturity=ga"), []);
    assert.deepEqual(await list_names("macos=11.0"), []);
    assert.equal((await list_names("model=claude-opus-5-6")).length, 4);
    assert.deepEqual(await list_names("sort=product&page_size=1&page=3"), ["Meld"]);
    assert.equal((await server.request("GET", "/api/v1/strategies?sort=evil")).status, 400);
    assert.equal((await server.request("GET", "/api/v1/strategies?page_size=100000")).status, 400);
});

test("resolution ranks strategies for a concrete installation", async () => {
    const query = "product_id=bundle:org.gnome.meld&version=3.21.0&installation_method=app_bundle&macos_version=27.2.1";
    const { body } = await server.request("GET", `/api/v1/resolve?${query}`);
    assert.equal(body.strategies.length, 1);
    assert.equal((await server.request("GET", "/api/v1/resolve?product_id=bundle:org.gnome.meld")).status, 400);
});

test("the browser catalog shows the triple, statistics and freshness, and escapes contributed text", async () => {
    const { text, headers } = await server.request("GET", "/");
    assert.match(headers.get("content-security-policy")!, /default-src 'none'/);
    for (const expected of ["Meld", "3.21.*", "Beta", "claude-opus-5-6", "100%", "Statistics updated"]) assert.ok(text.includes(expected), expected);
    assert.ok(!text.includes(hostile_name));
    assert.ok(text.includes("&lt;script&gt;"));
});

test("detail and comparison pages", async () => {
    const [meld, sizeup] = [load_strategy("meld"), load_strategy("sizeup")];
    const detail = await server.request("GET", `/strategies/${meld.revision_id}`);
    for (const expected of ["quarantine_source", "homebrew_cask", "Revision history", "Limitations", "passed"]) assert.ok(detail.text.includes(expected), expected);
    const comparison = await server.request("GET", `/compare?revision=${meld.revision_id}&revision=${sizeup.revision_id}`);
    assert.ok(comparison.text.includes("Meld") && comparison.text.includes("SizeUp"));
    assert.equal((await server.request("GET", "/strategies/nope")).status, 404);
});

test("products and statistics are public", async () => {
    assert.equal((await server.request("GET", "/api/v1/products?search=emacs")).body.products[0].product_id, "bundle:org.gnu.emacs");
    const { body } = await server.request("GET", "/api/v1/statistics/category");
    assert.ok(body.updated_at);
    assert.equal(body.counters.find((row: any) => row.key === "native_upgrade").successes, 1);
    assert.equal((await server.request("GET", "/api/v1/statistics/evil")).status, 400);
});
