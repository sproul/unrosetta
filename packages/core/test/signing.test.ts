import { test } from "node:test";
import assert from "node:assert/strict";
import { canonical_json, sha256_hex } from "../src/canonical_json.ts";
import { generate_signing_key_pair, open_envelope, sign_envelope } from "../src/signing.ts";

test("canonical json ignores key order, drops undefined, and rejects non-finite numbers", () => {
    assert.equal(canonical_json({ b: 1, a: [{ d: 1, c: undefined }] }), '{"a":[{"d":1}],"b":1}');
    assert.equal(sha256_hex({ a: 1, b: 2 }), sha256_hex({ b: 2, a: 1 }));
    assert.throws(() => canonical_json({ a: NaN }), /FAIL/);
});

test("an envelope opens only with the right key, purpose and untouched payload", () => {
    const keys = generate_signing_key_pair();
    const envelope = sign_envelope("manifest", { hello: 1 }, keys.private_key_pem);
    assert.deepEqual(open_envelope("manifest", envelope, keys.public_key_pem), { hello: 1 });
    assert.throws(() => open_envelope("release", envelope, keys.public_key_pem), /FAIL/);
    assert.throws(() => open_envelope("manifest", { ...envelope, payload: { hello: 2 } }, keys.public_key_pem), /FAIL/);
    assert.throws(() => open_envelope("manifest", envelope, generate_signing_key_pair().public_key_pem), /FAIL/);
    assert.throws(() => open_envelope("manifest", { nope: true }, keys.public_key_pem), /FAIL/);
});
