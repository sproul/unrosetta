/** A complete server on embedded PostgreSQL, with a scripted AI reviewer and scripted upstream sources. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { generate_signing_key_pair, seal_strategy, type Attempt_Completion, type Attempt_Start, type Observed_Product, type Sealed_Strategy } from "@unrosetta/core";
import { make_completion, make_start } from "../../core/test/attempt_fixtures.ts";
import { create_app } from "../src/app.ts";
import { make_github, type Github } from "../src/github.ts";
import type { Database, Queryable } from "../src/database.ts";
import { apply_migrations } from "../src/migrate.ts";
import type { Review_Services } from "../src/review.ts";

function adapt(source: PGlite | Transaction): Queryable {
    return {
        query: async <Row>(sql: string, parameters: unknown[] = []) => (await source.query<Row>(sql, parameters)).rows,
        run_script: async (sql: string) => void (await source.exec(sql)),
    };
}

export async function make_database(): Promise<Database> {
    const engine = await PGlite.create();
    const database: Database = {
        ...adapt(engine),
        transaction: (action) => engine.transaction((transaction) => action(adapt(transaction))) as ReturnType<typeof action>,
        close: () => engine.close(),
    };
    await apply_migrations(database);
    return database;
}

export type Test_Server = {
    database: Database;
    url: string;
    keys: ReturnType<typeof generate_signing_key_pair>;
    request: (method: string, path: string, body?: unknown, token?: string) => Promise<{ status: number; body: any; text: string; headers: Headers }>;
    close: () => Promise<void>;
};

/** Nothing listens on port 1, so a test that should not talk to GitHub cannot. */
const UNREACHABLE_GITHUB = make_github("unused", "http://127.0.0.1:1", "http://127.0.0.1:1");

export async function start_test_server(writes_per_minute = 10_000, github: Github = UNREACHABLE_GITHUB): Promise<Test_Server> {
    const database = await make_database();
    const listener = create_app(database, github, { writes_per_minute, registrations_per_hour: writes_per_minute, trusted_proxy_hops: 0 }).listen(0, "127.0.0.1");
    await new Promise((resolve) => listener.once("listening", resolve));
    const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    const request: Test_Server["request"] = async (method, path, body, token) => {
        const response = await fetch(url + path, {
            method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
            headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        });
        const text = await response.text();
        const is_json = response.headers.get("content-type")?.includes("json");
        return { status: response.status, text, body: is_json ? JSON.parse(text) : null, headers: response.headers };
    };
    let is_open = true;
    const close = async () => {
        if (!is_open) return;
        is_open = false;
        listener.closeAllConnections();
        listener.close();
        await database.close();
    };
    return { database, url, keys: generate_signing_key_pair(), request, close };
}

export function load_strategy(name = "meld", overrides: object = {}): Sealed_Strategy {
    const path = new URL(`../../../fixtures/strategies/${name}.json`, import.meta.url);
    return seal_strategy({ ...JSON.parse(readFileSync(path, "utf8")), ...overrides });
}

export async function register(server: Test_Server): Promise<string> {
    const { status, body } = await server.request("POST", "/api/v1/installations");
    if (status !== 201) throw new Error(`FAIL registration returned ${status}`);
    return body.token;
}

/** Much faster than starting another PostgreSQL. TRUNCATE is not blocked by the append-only row triggers. */
export async function empty_database({ database }: Test_Server): Promise<void> {
    await database.run_script(`TRUNCATE installations, contributors, products, audit_log, attempt_states, attempt_counters, catalog_manifests, client_releases RESTART IDENTITY CASCADE;
        UPDATE aggregation_checkpoint SET last_event_id = 0, updated_at = NULL;`);
}

/** Pretends that each destination was observed at the lowest version the strategy accepts. */
function observe_expected_destinations(strategy: Sealed_Strategy): Observed_Product[] {
    return strategy.destinations.map(({ product_id, name, version_expression }) =>
        ({ product_id, name, version: product_id === "bundle:org.gnome.meld" ? "3.22.3" : /[\d.]+/.exec(version_expression)![0] }));
}

export type Attempt_Changes = { start?: Partial<Attempt_Start>; completion?: Partial<Attempt_Completion> };

export async function report_attempt(server: Test_Server, token: string, strategy: Sealed_Strategy, changes: Attempt_Changes = {}): Promise<string> {
    const start = make_start({
        attempt_id: randomUUID(), strategy_id: strategy.strategy_id, revision_id: strategy.revision_id, category: strategy.category,
        strategy_authorship: strategy.authorship, intended_destinations: strategy.destinations, ...changes.start,
    });
    const verification = strategy.postconditions.map(({ check }) => ({ check, passed: true }));
    const completion = make_completion({ verification, actual_destinations: observe_expected_destinations(strategy), ...changes.completion });
    const started = await server.request("PUT", `/api/v1/attempts/${start.attempt_id}/start`, start, token);
    const completed = await server.request("PUT", `/api/v1/attempts/${start.attempt_id}/completion`, completion, token);
    if (started.status !== 200 || completed.status !== 200) throw new Error(`FAIL report: ${started.text} ${completed.text}`);
    return start.attempt_id;
}

export const FAILED: Attempt_Changes = { completion: { outcome: "failure", failure_classification: "install_failed", actual_destinations: [], verification: [] } };

export async function submit(server: Test_Server, strategy = load_strategy()): Promise<{ token: string; strategy: Sealed_Strategy; status: number; body: any }> {
    const token = await register(server);
    const evidence_attempt_id = await report_attempt(server, token, strategy);
    const { status, body } = await server.request("POST", "/api/v1/submissions", { strategy, evidence_attempt_id }, token);
    return { token, strategy, status, body };
}

export function make_review_services(overrides: Partial<Review_Services> = {}): Review_Services {
    return {
        verify_source: async () => [],
        review_with_ai: async () => ({ approved: true, findings: [], reviewer: "test-reviewer" }),
        ...overrides,
    };
}
