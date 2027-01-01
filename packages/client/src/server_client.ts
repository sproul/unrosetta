/** Everything the client says to or hears from the Unrosetta server. */
import { check_attempt_completion, check_attempt_start, describe_error, log_fail, log_ok, sha256_hex } from "@unrosetta/core";
import { CLIENT_VERSION, list_attempts, require_attempt, save_report_state, type Attempt_Record, type Report_State } from "./attempt_log.ts";
import { accept_catalog_envelope } from "./catalog_cache.ts";
import { load_configuration } from "./configuration.ts";
import { read_json_file_if_present, write_json_atomically } from "./file_system.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { state_path } from "./layout.ts";

type Server_Reply = { status: number; body: any };
export type Account = { login: string | null; level: "contributor" | "none" | "proven_contributor" };
type Sign_In_Progress = { status: "pending"; interval_seconds: number } | { status: "signed_in"; login: string };
type Installation = { installation_id: string; token: string; server_url: string };

const REQUEST_TIMEOUT_MS = 30_000;

function require_server_url(): string {
    const { server_url } = load_configuration();
    if (!server_url) throw new Error("FAIL no server is configured; run: unrosetta configure --server URL --public-key FILE");
    return server_url;
}

async function send_request(method: string, path: string, body?: unknown, token?: string): Promise<Server_Reply> {
    const response = await fetch(new URL(`/api/v1${path}`, require_server_url()), {
        method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: "error",
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "content-type": "application/json", "user-agent": `unrosetta/${CLIENT_VERSION}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    return { status: response.status, body: await response.json() };
}

function require_success({ status, body }: Server_Reply, action: string): any {
    if (status >= 200 && status < 300) return body;
    throw new Error(`FAIL could not ${action}: ${[body.error, ...(body.details ?? [])].join("; ")}`);
}

/** The server issues a random identity; nothing about this Mac or its user goes into it. */
/** One per server, because its token is the only way to sign out there again. */
async function get_installation_token(): Promise<string> {
    const path = state_path("installations", `${sha256_hex(require_server_url()).slice(0, 12)}.json`);
    const saved = read_json_file_if_present<Installation>(path);
    if (saved?.server_url === require_server_url()) return saved.token;
    const installation = require_success(await send_request("POST", "/installations"), "register this installation");
    write_json_atomically(path, { ...installation, server_url: require_server_url() });
    return installation.token;
}

export async function sync_catalog(): Promise<void> {
    const envelope = require_success(await send_request("GET", "/manifest"), "download the catalog");
    const { sequence, entries } = accept_catalog_envelope(envelope);
    log_ok(`catalog ${sequence} has ${entries.length} strategies`);
}

function is_worth_a_retry(status: number): boolean {
    return status === 429 || status >= 500;
}

/** Rate limits and server trouble are worth a retry; any other refusal is final. */
async function report_part(attempt: Attempt_Record, part: "completion" | "start", violations: string[]): Promise<Report_State> {
    const { attempt_id } = attempt.start;
    if (violations.length > 0) {
        log_fail(`the ${part} of attempt ${attempt_id} is not fit to send: ${violations.join("; ")}`);
        return "refused";
    }
    const { status, body } = await send_request("PUT", `/attempts/${attempt_id}/${part}`, attempt[part], await get_installation_token());
    if (status === 200) return "accepted";
    log_fail(`the server answered ${status} to the ${part} of attempt ${attempt_id}: ${body.error}`);
    return is_worth_a_retry(status) ? "unsent" : "refused";
}

async function report_attempt(attempt: Attempt_Record): Promise<void> {
    const { attempt_id } = attempt.start;
    const started = attempt.start_report === "unsent"
        ? save_report_state(attempt_id, { start_report: await report_part(attempt, "start", check_attempt_start(attempt.start)) })
        : attempt;
    if (started.start_report !== "accepted" || started.completion_report !== "unsent" || !started.completion) return;
    save_report_state(attempt_id, { completion_report: await report_part(started, "completion", check_attempt_completion(started.completion)) });
}

/** Sends what is queued. Being offline is normal: the queue is the journal itself, so nothing is lost. */
export async function report_attempts(): Promise<void> {
    if (!load_configuration().server_url) return;
    const queued = list_attempts().filter(({ start_report, completion_report }) => start_report === "unsent" || (start_report === "accepted" && completion_report === "unsent"));
    try {
        for (const attempt of queued) await report_attempt(attempt);
    } catch (error) {
        log_fail(`reports stay queued: ${describe_error(error)}`);
    }
}

export async function reserve_discovery({ product_id, version }: Inventory_Item): Promise<void> {
    require_success(await send_request("POST", "/reservations", { product_id, version }, await get_installation_token()), "reserve this discovery");
}

export async function contribute_attempt(attempt_id: string): Promise<string> {
    const { strategy, completion } = require_attempt(attempt_id);
    if (completion?.outcome !== "success") throw new Error("FAIL only successful, verified migrations can be contributed");
    const submission = { strategy, evidence_attempt_id: attempt_id };
    const { revision_id } = require_success(await send_request("POST", "/submissions", submission, await get_installation_token()), "contribute this strategy");
    log_ok(`contributed revision ${revision_id} for review`);
    return revision_id;
}

export async function start_sign_in(): Promise<{ user_code: string; verification_uri: string; interval_seconds: number; expires_in_seconds: number }> {
    return require_success(await send_request("POST", "/sign_in", undefined, await get_installation_token()), "start the sign-in");
}

/** null when the answer is unknown for now; the user may be busy in the browser, so the caller just asks again. */
export async function continue_sign_in(): Promise<Sign_In_Progress | null> {
    const token = await get_installation_token();
    const reply = await send_request("POST", "/sign_in/poll", undefined, token).catch(() => null);
    return reply === null || is_worth_a_retry(reply.status) ? null : require_success(reply, "sign in");
}

export async function sign_out(): Promise<void> {
    require_success(await send_request("DELETE", "/sign_in", undefined, await get_installation_token()), "sign out");
}

export async function fetch_account(): Promise<Account> {
    return require_success(await send_request("GET", "/contributor", undefined, await get_installation_token()), "load the account");
}

export async function fetch_release_envelopes(): Promise<unknown[]> {
    return require_success(await send_request("GET", "/releases"), "look for updates").releases;
}

export async function download_release_file(file_name: string): Promise<Buffer> {
    const response = await fetch(new URL(`/downloads/${encodeURIComponent(file_name)}`, require_server_url()), { redirect: "error" });
    if (!response.ok) throw new Error(`FAIL downloading ${file_name} returned ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
}
