import { readdirSync, readFileSync } from "node:fs";
import type { Database } from "./database.ts";

const MIGRATIONS_DIRECTORY = new URL("../migrations/", import.meta.url);

/** Applies each numbered SQL file once, each in its own transaction. Returns the newly applied files. */
export async function apply_migrations(database: Database): Promise<string[]> {
    await database.run_script("CREATE TABLE IF NOT EXISTS applied_migrations (file_name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const applied = new Set((await database.query<{ file_name: string }>("SELECT file_name FROM applied_migrations")).map(({ file_name }) => file_name));
    const pending = readdirSync(MIGRATIONS_DIRECTORY).filter((name) => name.endsWith(".sql") && !applied.has(name)).sort();
    for (const file_name of pending) {
        await database.transaction(async (transaction) => {
            await transaction.run_script(readFileSync(new URL(file_name, MIGRATIONS_DIRECTORY), "utf8"));
            await transaction.query("INSERT INTO applied_migrations (file_name) VALUES ($1)", [file_name]);
        });
    }
    return pending;
}
