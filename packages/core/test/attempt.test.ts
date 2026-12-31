import { test } from "node:test";
import assert from "node:assert/strict";
import { check_attempt_completion, check_attempt_start } from "../src/attempt.ts";
import { make_completion, make_start } from "./attempt_fixtures.ts";

test("valid start and completion records pass", () => {
    assert.deepEqual(check_attempt_start(make_start()), []);
    assert.deepEqual(check_attempt_completion(make_completion()), []);
});

test("mandatory fields cannot be omitted, and unknown versions must be explicit nulls", () => {
    for (const field of ["macos_version", "source", "intended_destinations", "strategy_authorship"]) {
        const record: any = make_start();
        delete record[field];
        assert.ok(check_attempt_start(record).length > 0, field);
    }
    const record: any = make_start();
    delete record.source.version;
    assert.ok(check_attempt_start(record).length > 0);
    record.source.version = null;
    assert.deepEqual(check_attempt_start(record), []);
});

test("a success needs passing verification; a failure needs a classification", () => {
    assert.ok(check_attempt_completion(make_completion({ verification: [] })).length > 0);
    assert.ok(check_attempt_completion(make_completion({ verification: [{ check: "source_inactive", passed: false }] })).length > 0);
    assert.ok(check_attempt_completion(make_completion({ outcome: "failure" })).length > 0);
    assert.deepEqual(check_attempt_completion(make_completion({ outcome: "failure", failure_classification: "install_failed" })), []);
});

test("raw logs and private paths are refused", () => {
    assert.ok(check_attempt_completion({ ...make_completion(), log: "x" }).length > 0);
    const record = make_start();
    record.source.name = "/Users/alice/Secret.app";
    assert.ok(check_attempt_start(record).length > 0);
});
