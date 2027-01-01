import { join } from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { describe_error, log_fail } from "@unrosetta/core";
import { make_api_router, type Rate_Limits } from "./api_routes.ts";
import type { Database } from "./database.ts";
import type { Github } from "./github.ts";
import { Http_Error } from "./http_error.ts";
import { make_page_router } from "./page_routes.ts";
import { RELEASES_DIRECTORY } from "./releases.ts";

export type App_Options = Rate_Limits & {
    /** How many reverse proxies are in front; rate limits rely on the client address being right. */
    trusted_proxy_hops: number;
};

const SECURITY_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
};

function set_security_headers(_request: Request, response: Response, next: NextFunction): void {
    response.set(SECURITY_HEADERS);
    next();
}

/** Only messages written for callers leave the server; everything else is logged and hidden. */
function send_error(error: unknown, _request: Request, response: Response, _next: NextFunction): void {
    if (error instanceof Http_Error) {
        response.status(error.status).json({ error: error.message, details: error.details });
        return;
    }
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) log_fail(`request failed: ${describe_error(error)}`);
    response.status(status).json({ error: status >= 500 ? "internal error" : "the request is malformed or too large", details: [] });
}

export function create_app(database: Database, github: Github, options: App_Options): Express {
    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", options.trusted_proxy_hops);
    app.use(set_security_headers);
    app.use("/static", express.static(join(import.meta.dirname, "../public")));
    app.use("/downloads", express.static(RELEASES_DIRECTORY, { index: false }));
    app.use(express.json({ limit: "256kb" }));
    app.use("/api/v1", make_api_router(database, github, options));
    app.use("/", make_page_router(database));
    app.use(() => { throw new Http_Error(404, "not found"); });
    app.use(send_error);
    return app;
}
