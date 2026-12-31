/** Downloads a newer signed client. Installing it stays a deliberate step for the user. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { compare_versions, log_ok, open_envelope, parse_version, type Release_Manifest } from "@unrosetta/core";
import { CLIENT_VERSION } from "./attempt_log.ts";
import { load_configuration } from "./configuration.ts";
import { make_private_directory } from "./file_system.ts";
import { state_path } from "./layout.ts";
import { download_release_file, fetch_release_envelopes } from "./server_client.ts";

function is_newer({ version }: Release_Manifest): boolean {
    return compare_versions(parse_version(version), parse_version(CLIENT_VERSION)) === 1;
}

async function find_newest_release(): Promise<Release_Manifest | null> {
    const { public_key_pem } = load_configuration();
    if (!public_key_pem) throw new Error("FAIL no release signing key is configured");
    const releases = (await fetch_release_envelopes()).map((envelope) => open_envelope<Release_Manifest>("release", envelope, public_key_pem));
    return releases.filter(is_newer).sort((a, b) => compare_versions(parse_version(b.version), parse_version(a.version)) ?? 0)[0] ?? null;
}

export async function download_update(): Promise<string | null> {
    const release = await find_newest_release();
    if (!release) return null;
    const content = await download_release_file(release.file_name);
    if (createHash("sha256").update(content).digest("hex") !== release.sha256) throw new Error("FAIL the update does not match its signed checksum");
    make_private_directory(state_path("updates"));
    const path = state_path("updates", basename(release.file_name));
    writeFileSync(path, content, { mode: 0o600 });
    log_ok(`downloaded and verified version ${release.version}`);
    return path;
}
