/**
 * Secrets and operator-supplied values live in private files under ~/.unrosetta-server, never in the
 * repository or the environment. Under systemd each process gets only the files it needs, in the
 * directory that systemd names in CREDENTIALS_DIRECTORY; see util/deploy.sh.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Secret_Name = "anthropic_api_key" | "database_url" | "github_client_id" | "signing_key.pem";
type Secret_Source = { directory: string; forbidden_permissions: number };

/** systemd admits the service through an access list, which shows up as group permissions. */
const SOURCE: Secret_Source = process.env.CREDENTIALS_DIRECTORY
    ? { directory: process.env.CREDENTIALS_DIRECTORY, forbidden_permissions: 0o007 }
    : { directory: join(homedir(), ".unrosetta-server"), forbidden_permissions: 0o077 };
export const SECRETS_DIRECTORY = SOURCE.directory;

export function read_secret_file(path: string, forbidden_permissions: number): string {
    if ((statSync(path).mode & forbidden_permissions) !== 0) throw new Error(`FAIL ${path} must not be accessible to other users; run: chmod 600 ${path}`);
    const secret = readFileSync(path, "utf8").trim();
    if (secret === "") throw new Error(`FAIL ${path} is empty`);
    return secret;
}

export function read_secret(name: Secret_Name): string {
    return read_secret_file(join(SECRETS_DIRECTORY, name), SOURCE.forbidden_permissions);
}
