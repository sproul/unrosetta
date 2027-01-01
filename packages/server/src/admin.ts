/** Operator commands. There is deliberately no HTTP endpoint for any of these. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe_error, generate_signing_key_pair, log_fail, log_ok } from "@unrosetta/core";
import { rebuild_statistics } from "./aggregation.ts";
import { connect_database, type Database } from "./database.ts";
import { make_github } from "./github.ts";
import { apply_migrations } from "./migrate.ts";
import { publish_release } from "./releases.ts";
import { change_security_state } from "./revisions.ts";
import { read_secret, SECRETS_DIRECTORY } from "./secrets.ts";

const USAGE = `Usage: admin COMMAND
    add_alias ALIAS PRODUCT_ID
    check_github
    generate_signing_key
    migrate
    publish_release FILE VERSION
    quarantine REVISION_ID REASON
    rebuild_statistics
    revoke REVISION_ID REASON`;

async function with_database(action: (database: Database) => Promise<void>): Promise<void> {
    const database = connect_database(read_secret("database_url"));
    try {
        await action(database);
    } finally {
        await database.close();
    }
}

function generate_signing_key(): void {
    const path = join(SECRETS_DIRECTORY, "signing_key.pem");
    if (existsSync(path)) throw new Error(`FAIL ${path} exists; replacing it would lock out every installed client`);
    const { private_key_pem, public_key_pem } = generate_signing_key_pair();
    mkdirSync(SECRETS_DIRECTORY, { recursive: true, mode: 0o700 });
    writeFileSync(path, private_key_pem, { mode: 0o600, flag: "wx" });
    console.log(public_key_pem);
    log_ok(`wrote ${path}; clients need the public key above`);
}

async function run_admin_command(command: string | undefined, first = "", second = ""): Promise<void> {
    switch (command) {
        case "add_alias":
            return with_database(async (database) => void (await database.query("INSERT INTO product_aliases (alias, product_id) VALUES ($1, $2)", [first, second])));
        case "check_github":
            await make_github(read_secret("github_client_id")).start_device_flow();
            return log_ok("GitHub accepts the client id, and device flow is enabled");
        case "generate_signing_key":
            return generate_signing_key();
        case "migrate":
            return with_database(async (database) => log_ok(`applied migrations: ${(await apply_migrations(database)).join(", ") || "none"}`));
        case "publish_release":
            return with_database(async (database) => log_ok(`published ${(await publish_release(database, first, second, read_secret("signing_key.pem"))).file_name}`));
        case "quarantine":
            return with_database((database) => change_security_state(database, first, "quarantined", "operator", second));
        case "rebuild_statistics":
            return with_database(async (database) => log_ok(`replayed ${await rebuild_statistics(database)} events`));
        case "revoke":
            return with_database((database) => change_security_state(database, first, "revoked", "operator", second));
        default:
            throw new Error(`FAIL unknown command\n${USAGE}`);
    }
}

try {
    await run_admin_command(...(process.argv.slice(2) as [string, string, string]));
} catch (error) {
    log_fail(describe_error(error));
    process.exitCode = 2;
}
