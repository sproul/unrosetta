import { test } from "node:test";
import assert from "node:assert/strict";
import { rank_strategies, wilson_lower_bound } from "../src/ranking.ts";
import { find_inapplicability_reasons } from "../src/applicability.ts";
import type { Catalog_Entry } from "../src/catalog_types.ts";
import { seal_strategy } from "../src/strategy.ts";
import { load_strategy_fixture } from "./fixtures.ts";

function make_entry(fixture: string, overrides: Partial<Catalog_Entry> = {}, content: object = {}): Catalog_Entry {
    return {
        strategy: seal_strategy({ ...load_strategy_fixture(fixture), ...content }),
        security_state: "approved", maturity: "beta",
        stats: { successes: 0, failures: 0, interrupted: 0, rolled_back: 0, total: 0, independent_successes: 0 },
        ...overrides,
    };
}
const stats = (successes: number, failures: number) =>
    ({ successes, failures, interrupted: 0, rolled_back: 0, total: successes + failures, independent_successes: successes });

test("wilson bound prefers a large good sample over a tiny perfect one", () => {
    assert.equal(wilson_lower_bound(0, 0), 0);
    assert.ok(wilson_lower_bound(97, 100) > wilson_lower_bound(2, 2));
});

test("GA beats beta, and a native upgrade beats a substitution", () => {
    const beta = make_entry("meld", { stats: stats(2, 0) });
    const ga = make_entry("meld", { maturity: "ga", stats: stats(97, 3) }, { version_expression: "*" });
    const substitute = make_entry("meld", { maturity: "ga", stats: stats(500, 0) }, { category: "alternative_product" });
    assert.deepEqual(rank_strategies([substitute, beta, ga]), [ga, beta, substitute]);
});

test("among equals the more specific version expression wins, then evidence", () => {
    const wide = make_entry("meld", { stats: stats(5, 0) }, { version_expression: "*" });
    const narrow = make_entry("meld", {}, { version_expression: "3.21.0.osx3" });
    assert.deepEqual(rank_strategies([wide, narrow]), [narrow, wide]);
    const proven = make_entry("meld", { stats: stats(50, 1) }, { version_expression: "*", strategy_id: "0197b3a0-0000-7000-8000-0000000000ff" });
    assert.deepEqual(rank_strategies([wide, proven]), [proven, wide]);
});

test("applicability checks product, version, installation method and macOS", () => {
    const strategy = seal_strategy(load_strategy_fixture("meld"));
    const target = { product_id: "bundle:org.gnome.meld", version: "3.21.0.osx3", installation_method: "app_bundle" as const, macos_version: "27.2.1" };
    assert.deepEqual(find_inapplicability_reasons(strategy, target), []);
    assert.equal(find_inapplicability_reasons(strategy, { ...target, product_id: "bundle:other.app" }).length, 1);
    assert.equal(find_inapplicability_reasons(strategy, { ...target, version: null }).length, 1);
    assert.equal(find_inapplicability_reasons(strategy, { ...target, installation_method: "homebrew_formula" }).length, 1);
    assert.equal(find_inapplicability_reasons(strategy, { ...target, macos_version: "11.0" }).length, 1);
});
