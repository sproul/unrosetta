import { Router, type Request, type RequestHandler, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { attempt_schema, find_inapplicability_reasons, rank_strategies, strategy_schema, type Installation_Method } from "@unrosetta/core";
import { COUNTER_DIMENSIONS, load_statistics } from "./aggregation.ts";
import { record_attempt_completion, record_attempt_start } from "./attempts.ts";
import { query_catalog, read_text, search_products } from "./catalog_query.ts";
import { continue_sign_in, credit_revisions, load_contributor, sign_out, start_sign_in, type Credited_Revision } from "./contributors.ts";
import type { Database } from "./database.ts";
import type { Github } from "./github.ts";
import { Http_Error } from "./http_error.ts";
import { make_authenticator, register_installation } from "./installations.ts";
import { load_release_envelopes } from "./releases.ts";
import { reserve_discovery } from "./reservations.ts";
import { load_public_revisions, load_reviews, load_submission_status, submit_revision, type Public_Revision } from "./revisions.ts";
import { load_latest_catalog } from "./signer.ts";

export type Rate_Limits = { writes_per_minute: number; registrations_per_hour: number };

export async function require_public_revision(database: Database, revision_id: string): Promise<{ revision: Credited_Revision; history: Public_Revision[] }> {
    const revisions = await load_public_revisions(database, ["approved", "quarantined", "revoked"]);
    const revision = revisions.find(({ strategy }) => strategy.revision_id === revision_id);
    if (!revision) throw new Http_Error(404, "no such revision");
    const history = revisions.filter(({ strategy }) => strategy.strategy_id === revision.strategy.strategy_id)
        .sort((a, b) => b.submitted_at.getTime() - a.submitted_at.getTime());
    const [credited] = await credit_revisions(database, [revision]);
    return { revision: credited!, history };
}

function require_found<Value>(value: Value | null, description: string): Value {
    if (value === null) throw new Http_Error(404, `no such ${description}`);
    return value;
}

async function resolve_strategies(database: Database, request: Request) {
    const [product_id, version, installation_method, macos_version] = ["product_id", "version", "installation_method", "macos_version"].map((name) => read_text(request.query, name)) as [string, string, string, string];
    if (!product_id || !installation_method || !/^\d+(\.\d+)*$/.test(macos_version)) {
        throw new Http_Error(400, "product_id, installation_method and macos_version are required");
    }
    const target = { product_id, version: version || null, installation_method: installation_method as Installation_Method, macos_version };
    const approved = await load_public_revisions(database, ["approved"]);
    return { strategies: rank_strategies(approved.filter(({ strategy }) => find_inapplicability_reasons(strategy, target).length === 0)) };
}

async function load_revocations(database: Database) {
    const revisions = await load_public_revisions(database, ["quarantined", "revoked"]);
    return { revocations: revisions.map(({ strategy, security_state, state_reason }) => ({ revision_id: strategy.revision_id, security_state, reason: state_reason })) };
}

function add_catalog_routes(router: Router, database: Database): void {
    router.get("/strategies", async (request, response) => void response.json(await query_catalog(database, request.query)));
    router.get("/products", async (request, response) => void response.json({ products: await search_products(database, read_text(request.query, "search")) }));
    router.get("/resolve", async (request, response) => void response.json(await resolve_strategies(database, request)));
    router.get("/revocations", async (_request, response) => void response.json(await load_revocations(database)));
    router.get("/revisions/:revision_id", async (request, response) => {
        const { revision, history } = await require_public_revision(database, request.params.revision_id);
        const reviews = await load_reviews(database, revision.strategy.revision_id);
        response.json({ ...revision, reviews, history: history.map(({ strategy }) => strategy.revision_id) });
    });
    router.get("/statistics/:dimension", async (request, response) => {
        if (!(COUNTER_DIMENSIONS as readonly string[]).includes(request.params.dimension)) throw new Http_Error(400, `dimension must be one of ${COUNTER_DIMENSIONS.join(", ")}`);
        response.json(await load_statistics(database, request.params.dimension));
    });
}

function add_distribution_routes(router: Router, database: Database): void {
    router.get("/health", async (_request, response) => { await database.query("SELECT 1"); response.json({ status: "ok" }); });
    router.get("/manifest", async (_request, response) => void response.json(require_found(await load_latest_catalog(database), "catalog")));
    router.get("/releases", async (_request, response) => void response.json({ releases: await load_release_envelopes(database) }));
    router.get("/schemas/strategy", (_request, response) => void response.json(strategy_schema));
    router.get("/schemas/attempt", (_request, response) => void response.json(attempt_schema));
    router.get("/submissions/:revision_id", async (request, response) =>
        void response.json(require_found(await load_submission_status(database, request.params.revision_id), "submission")));
}

function get_installation(response: Response): string {
    return response.locals.installation_id as string;
}

function add_account_routes(router: Router, database: Database, github: Github, protect: RequestHandler[]): void {
    router.get("/contributor", protect, async (_request: Request, response: Response) => void response.json(await load_contributor(database, get_installation(response))));
    router.post("/sign_in", protect, async (_request: Request, response: Response) => void response.json(await start_sign_in(database, github, get_installation(response))));
    router.post("/sign_in/poll", protect, async (_request: Request, response: Response) => void response.json(await continue_sign_in(database, github, get_installation(response))));
    router.delete("/sign_in", protect, async (_request: Request, response: Response) => {
        await sign_out(database, get_installation(response));
        response.json({ status: "signed_out" });
    });
}

function add_write_routes(router: Router, database: Database, limits: Rate_Limits, protect: RequestHandler[]): void {
    const limit_registrations = rateLimit({ windowMs: 3_600_000, limit: limits.registrations_per_hour, legacyHeaders: false });
    router.post("/installations", limit_registrations, async (_request, response) => void response.status(201).json(await register_installation(database)));
    router.put("/attempts/:attempt_id/start", protect, async (request: Request<{ attempt_id: string }>, response: Response) => {
        await record_attempt_start(database, get_installation(response), request.params.attempt_id, request.body);
        response.json({ status: "recorded" });
    });
    router.put("/attempts/:attempt_id/completion", protect, async (request: Request<{ attempt_id: string }>, response: Response) => {
        await record_attempt_completion(database, get_installation(response), request.params.attempt_id, request.body);
        response.json({ status: "recorded" });
    });
    router.post("/reservations", protect, async (request: Request, response: Response) => {
        const expires_at = await reserve_discovery(database, get_installation(response), request.body?.product_id, request.body?.version);
        response.status(201).json({ expires_at });
    });
    router.post("/submissions", protect, async (request: Request, response: Response) => {
        const revision_id = await submit_revision(database, get_installation(response), request.body);
        response.status(202).json({ revision_id, status_url: `/api/v1/submissions/${revision_id}` });
    });
}

export function make_api_router(database: Database, github: Github, limits: Rate_Limits): Router {
    const router = Router();
    const protect = [rateLimit({ windowMs: 60_000, limit: limits.writes_per_minute, legacyHeaders: false }), make_authenticator(database)];
    add_catalog_routes(router, database);
    add_distribution_routes(router, database);
    add_account_routes(router, database, github, protect);
    add_write_routes(router, database, limits, protect);
    return router;
}
