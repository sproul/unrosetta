/** The real update path: publish on the server, then download and verify with the client. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generate_signing_key_pair } from "@unrosetta/core";
import { make_sandbox } from "../../client/test/sandbox.ts";
import { save_configuration } from "../../client/src/configuration.ts";
import { download_update } from "../../client/src/updates.ts";
import { publish_release, RELEASES_DIRECTORY } from "../src/releases.ts";
import { start_test_server } from "./harness.ts";

test("only a newer, correctly signed and unaltered release is downloaded", async (context) => {
    const server = await start_test_server();
    const sandbox = make_sandbox();
    const package_path = sandbox.write("build/Release-Test.zip", "new client");
    const published_path = join(RELEASES_DIRECTORY, "Release-Test-99.0.0.zip");
    context.after(() => { rmSync(published_path, { force: true }); return server.close(); });
    save_configuration({ server_url: server.url, public_key_pem: server.keys.public_key_pem });
    assert.equal(await download_update(), null);

    chmodSync(package_path, 0o600);
    await publish_release(server.database, package_path, "99.0.0", server.keys.private_key_pem);
    assert.equal(statSync(published_path).mode & 0o777, 0o644, "the server runs as another user");
    const downloaded_path = await download_update();
    assert.equal(readFileSync(downloaded_path!, "utf8"), "new client");

    rmSync(downloaded_path!);
    writeFileSync(published_path, "altered on the server");
    await assert.rejects(download_update(), /signed checksum/);
    assert.equal(existsSync(downloaded_path!), false);

    save_configuration({ public_key_pem: generate_signing_key_pair().public_key_pem });
    await assert.rejects(download_update(), /signature/);
});

test("release versions must be plain numbers", async (context) => {
    const server = await start_test_server();
    context.after(() => server.close());
    await assert.rejects(publish_release(server.database, "/nonexistent.zip", "../1.0.0", server.keys.private_key_pem), /not like 1.2.3/);
});
