/** The only code that installs software. Every argument is either fixed here or validated by policy. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { APPROVED_TAPS, type Distribution_Source, type Homebrew_Source, type Https_Zip_Source } from "@unrosetta/core";
import { require_command_output, run_command } from "./command_runner.ts";
import { make_private_directory, path_is_occupied } from "./file_system.ts";
import { layout, state_path } from "./layout.ts";
import { Migration_Error } from "./migration_error.ts";

const INSTALL_TIMEOUT_MS = 30 * 60_000;
/** Homebrew must not remove, upgrade or clean up anything beyond what was asked for. */
const HOMEBREW_ENVIRONMENT = {
    HOMEBREW_CASK_OPTS: "--require-sha",
    HOMEBREW_NO_ANALYTICS: "1",
    HOMEBREW_NO_AUTOREMOVE: "1",
    HOMEBREW_NO_INSTALL_CLEANUP: "1",
    HOMEBREW_NO_INSTALL_UPGRADE: "1",
};

function install_with_homebrew({ kind, token }: Homebrew_Source): void {
    const brew = join(layout.native_homebrew_prefix, "bin/brew");
    const type_flag = kind === "homebrew_cask" ? "--cask" : "--formula";
    require_command_output("/usr/bin/arch", ["-arm64", brew, "install", type_flag, `${APPROVED_TAPS[kind]}/${token}`],
        { timeout_ms: INSTALL_TIMEOUT_MS, environment: HOMEBREW_ENVIRONMENT });
}

function download_archive({ url, sha256 }: Https_Zip_Source, archive_path: string): void {
    require_command_output("/usr/bin/curl", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https",
        "--output", archive_path, "--", url], { timeout_ms: INSTALL_TIMEOUT_MS });
    const actual_sha256 = createHash("sha256").update(readFileSync(archive_path)).digest("hex");
    if (actual_sha256 !== sha256) throw new Error(`FAIL the download has checksum ${actual_sha256}, expected ${sha256}`);
}

function verify_signature(bundle_path: string, team_id: string): void {
    require_command_output("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle_path]);
    const { stderr } = run_command("/usr/bin/codesign", ["-dv", bundle_path]);
    if (!stderr.split("\n").includes(`TeamIdentifier=${team_id}`)) throw new Error(`FAIL ${bundle_path} is not signed by team ${team_id}`);
    require_command_output("/usr/sbin/spctl", ["--assess", "--type", "execute", bundle_path]);
}

function install_from_zip(source: Https_Zip_Source): void {
    make_private_directory(state_path("staging"));
    const staging_directory = mkdtempSync(state_path("staging", "download-"));
    const archive_path = join(staging_directory, "archive.zip");
    download_archive(source, archive_path);
    const extracted_directory = join(staging_directory, "extracted");
    require_command_output("/usr/bin/ditto", ["-x", "-k", archive_path, extracted_directory]);
    const bundle_path = join(extracted_directory, source.bundle_name);
    if (!existsSync(bundle_path)) throw new Error(`FAIL the archive does not contain ${source.bundle_name}`);
    verify_signature(bundle_path, source.team_id);
    const destination = join(layout.applications_directory, source.bundle_name);
    if (path_is_occupied(destination)) throw new Error(`FAIL ${destination} is occupied`);
    renameSync(bundle_path, destination);
}

export function install_from_source(source: Distribution_Source): void {
    try {
        if (source.kind === "https_zip") install_from_zip(source);
        else install_with_homebrew(source);
    } catch (error) {
        throw new Migration_Error("install_failed", (error as Error).message.replace(/^FAIL /, ""));
    }
}
