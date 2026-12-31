import { test } from "node:test";
import assert from "node:assert/strict";
import { compare_versions, parse_version } from "../src/version.ts";
import { is_valid_version_expression, version_matches, version_specificity } from "../src/version_expression.ts";

const MATCH_CASES: [expression: string, version: string | null, expected: boolean][] = [
    ["*", "3.1.4", true],
    ["*", "HEAD-abc123", true],
    ["*", null, false],
    ["*", "", false],
    ["*", "unknown", false],
    ["2.*", "2.0", true],
    ["2.*", "2", true],
    ["2.*", "2.9.1-beta", true],
    ["2.*", "20.1", false],
    ["3.1.*", "3.1.4", true],
    ["3.1.*", "3.10.4", false],
    ["3.1.4", "3.1.4", true],
    ["3.1.4", "v3.1.4", true],
    ["3.1", "3.1.0", true],
    ["3.1.4", "3.1.40", false],
    ["3.1.4", "3.1.4-rc1", false],
    ["3.21.0.osx3", "3.21.0.osx3", true],
    ["3.21.0", "3.21.0.osx3", false],
    [">=2.0 <3.0", "2.0", true],
    [">=2.0 <3.0", "2.99.99", true],
    [">=2.0 <3.0", "3.0", false],
    [">=2.0 <3.0", "3.0-beta1", false],
    [">=2.0 <3.0", "2.0-beta1", false],
    [">=2.0 <3.0", null, false],
    [">=3.0 <3.22", "3.21.0.osx3", true],
    [">=3.21.0 <3.22", "3.21.0.osx3", false],
    [">=2.0 <3.0", "HEAD-abc123", false],
    ["HEAD-abc123", "HEAD-abc123", true],
    [">=2023.1 <2025", "2024.3", true],
    [">=2.0 <30000000", "20240115", false],
    [">=2024-01-01 <2025-01-01", "20240115", true],
    ["2024.*", "2024-06-30", true],
    [">1.0 <=1.2", "1.2", true],
    ["1.24.5", "1.24.5_1", false],
    [">=1.24.5 <1.25", "1.24.5_1", true],
];

for (const [expression, version, expected] of MATCH_CASES) {
    test(`${expression} ${expected ? "matches" : "does not match"} ${version}`, () => {
        assert.equal(version_matches(expression, version), expected);
    });
}

test("malformed expressions are invalid and matching them throws", () => {
    for (const expression of ["", " ", "2.*.1", "**", ">=", ">=2.0 || <1", "^2.0", "~1", "$(id)", ">=HEAD-abc <3", ">=3.0 <2.0", "2 3", "x".repeat(200)]) {
        assert.equal(is_valid_version_expression(expression), false, expression);
        assert.throws(() => version_matches(expression, "1.0"), /FAIL/);
    }
});

test("comparison is numeric, orders prereleases, and refuses to mix version schemes", () => {
    const compare = (a: string, b: string) => compare_versions(parse_version(a), parse_version(b));
    assert.equal(compare("1.10", "1.9"), 1);
    assert.equal(compare("1.0-beta2", "1.0-beta10"), -1);
    assert.equal(compare("1.0-rc1", "1.0"), -1);
    assert.equal(compare("1.0-alpha", "1.0-beta"), -1);
    assert.equal(compare("1.0+build7", "1.0"), 0);
    assert.equal(compare("2024-01-01", "3.0"), undefined);
    assert.equal(compare("abc", "3.0"), undefined);
});

test("specificity ranks exact over ranges and deep wildcards over *", () => {
    const ordered = ["*", "2.*", "2.1.*", "2.1.3"].map(version_specificity);
    assert.deepEqual(ordered, [...ordered].sort((a, b) => a - b));
    assert.ok(version_specificity(">=2.0 <3.0") > version_specificity("*"));
    assert.ok(version_specificity("2.1.3") > version_specificity(">=2.0 <3.0"));
});
