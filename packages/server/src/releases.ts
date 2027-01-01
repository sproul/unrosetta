import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { sign_envelope, type Release_Manifest } from "@unrosetta/core";
import type { Database, Queryable } from "./database.ts";

export const RELEASES_DIRECTORY = join(import.meta.dirname, "../releases");

export async function publish_release(database: Database, file_path: string, version: string, private_key_pem: string): Promise<Release_Manifest> {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`FAIL release version ${version} is not like 1.2.3`);
    const file_name = `${basename(file_path, extname(file_path))}-${version}${extname(file_path)}`;
    const sha256 = createHash("sha256").update(readFileSync(file_path)).digest("hex");
    const manifest: Release_Manifest = { version, file_name, sha256, published_at: new Date().toISOString() };
    mkdirSync(RELEASES_DIRECTORY, { recursive: true });
    await database.transaction(async (transaction) => {
        await transaction.query("INSERT INTO client_releases (version, file_name, envelope) VALUES ($1, $2, $3::jsonb)",
            [version, file_name, JSON.stringify(sign_envelope("release", manifest, private_key_pem))]);
        copyFileSync(file_path, join(RELEASES_DIRECTORY, file_name));
        chmodSync(join(RELEASES_DIRECTORY, file_name), 0o644);
    });
    return manifest;
}

export async function load_release_envelopes(database: Queryable): Promise<unknown[]> {
    const rows = await database.query<{ envelope: unknown }>("SELECT envelope FROM client_releases ORDER BY published_at DESC LIMIT 20");
    return rows.map(({ envelope }) => envelope);
}
