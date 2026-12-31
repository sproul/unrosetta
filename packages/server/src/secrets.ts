/** Secrets live in private files under ~/.unrosetta-server, never in the repository or the environment. */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Secret_Name = "anthropic_api_key" | "database_url" | "signing_key.pem";
export const SECRETS_DIRECTORY = join(homedir(), ".unrosetta-server");

export function read_secret(name: Secret_Name): string {
    const path = join(SECRETS_DIRECTORY, name);
    if ((statSync(path).mode & 0o077) !== 0) throw new Error(`FAIL ${path} must not be accessible to other users; run: chmod 600 ${path}`);
    const secret = readFileSync(path, "utf8").trim();
    if (secret === "") throw new Error(`FAIL ${path} is empty`);
    return secret;
}
