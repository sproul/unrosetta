import { Router } from "express";
import { load_statistics_time } from "./aggregation.ts";
import { require_public_revision } from "./api_routes.ts";
import { render_catalog, render_comparison, render_revision } from "./catalog_pages.ts";
import { query_catalog } from "./catalog_query.ts";
import type { Database } from "./database.ts";
import { Http_Error } from "./http_error.ts";
import { load_reviews } from "./revisions.ts";

const LARGEST_COMPARISON = 4;

export function make_page_router(database: Database): Router {
    const router = Router();
    router.get("/", async (request, response) => {
        response.send(render_catalog(await query_catalog(database, request.query), request.query, await load_statistics_time(database)));
    });
    router.get("/strategies/:revision_id", async (request, response) => {
        const { revision, history } = await require_public_revision(database, request.params.revision_id);
        const reviews = await load_reviews(database, revision.strategy.revision_id);
        response.send(render_revision(revision, history, reviews, await load_statistics_time(database)));
    });
    router.get("/compare", async (request, response) => {
        const revision_ids = [request.query.revision ?? []].flat().map(String);
        if (revision_ids.length < 2 || revision_ids.length > LARGEST_COMPARISON) throw new Http_Error(400, `choose 2 to ${LARGEST_COMPARISON} strategies to compare`);
        const found = await Promise.all(revision_ids.map((revision_id) => require_public_revision(database, revision_id)));
        response.send(render_comparison(found.map(({ revision }) => revision)));
    });
    return router;
}
