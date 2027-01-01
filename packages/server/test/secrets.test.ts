import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { read_secret_file } from "../src/secrets.ts";

test("a secret must be private and not empty", () => {
    const path = join(mkdtempSync(join(tmpdir(), "unrosetta-secret-")), "secret");
    writeFileSync(path, "value\n", { mode: 0o600 });
    assert.equal(read_secret_file(path, 0o077), "value");
    chmodSync(path, 0o640);
    assert.throws(() => read_secret_file(path, 0o077), /chmod 600/);
    assert.equal(read_secret_file(path, 0o007), "value", "systemd shows its own access list as group permissions");
    writeFileSync(path, " \n");
    assert.throws(() => read_secret_file(path, 0o007), /empty/);
});
