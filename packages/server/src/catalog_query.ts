/** Search and filters over the published catalog, shared by the REST API and the browser pages. */
import { is_known_version, STRATEGY_CATEGORIES, version_matches, wilson_lower_bound } from "@unrosetta/core";
import { credit_revisions, type Credited_Revision } from "./contributors.ts";
import type { Database } from "./database.ts";
import { Http_Error } from "./http_error.ts";
import { load_public_revisions, type Public_Revision } from "./revisions.ts";

export type Query_Parameters = Record<string, unknown>;
export type Catalog_Page = { strategies: Credited_Revision[]; total: number; page: number; page_size: number };
type Comparison = (a: Public_Revision, b: Public_Revision) => number;

const LARGEST_PAGE = 100;
const LONGEST_PARAMETER = 200;

function get_success_score({ stats }: Public_Revision): number {
    return wilson_lower_bound(stats.successes, stats.total);
}

export const SORT_ORDERS: Record<string, Comparison> = {
    newest: (a, b) => b.strategy.created_at.localeCompare(a.strategy.created_at),
    product: (a, b) => a.strategy.product.name.localeCompare(b.strategy.product.name),
    success: (a, b) => get_success_score(b) - get_success_score(a),
};

export function read_text(parameters: Query_Parameters, name: string): string {
    const value = parameters[name] ?? "";
    if (typeof value !== "string" || value.length > LONGEST_PARAMETER) throw new Http_Error(400, `${name} is invalid`);
    return value.trim();
}

function read_choice(parameters: Query_Parameters, name: string, choices: readonly string[]): string {
    const value = read_text(parameters, name);
    if (value !== "" && !choices.includes(value)) throw new Http_Error(400, `${name} must be one of ${choices.join(", ")}`);
    return value;
}

function read_number(parameters: Query_Parameters, name: string, fallback: number, largest: number): number {
    const text = read_text(parameters, name);
    if (text === "") return fallback;
    const value = Number(text);
    if (!Number.isInteger(value) || value < 1 || value > largest) throw new Http_Error(400, `${name} must be between 1 and ${largest}`);
    return value;
}

function macos_is_covered({ strategy }: Public_Revision, macos: string): boolean {
    const { min, max } = strategy.macos;
    return version_matches(`>=${min}`, macos) && (max === null || version_matches(`<=${max}`, macos) || version_matches(`${max}.*`, macos));
}

function make_filter(parameters: Query_Parameters, aliased_products: Set<string>): (revision: Public_Revision) => boolean {
    const search = read_text(parameters, "search").toLowerCase();
    const [version, version_expression, macos, model] = ["version", "version_expression", "macos", "model"].map((name) => read_text(parameters, name)) as [string, string, string, string];
    const category = read_choice(parameters, "category", STRATEGY_CATEGORIES);
    const maturity = read_choice(parameters, "maturity", ["beta", "ga"]);
    return (revision) => {
        const { product, authorship, ...strategy } = revision.strategy;
        return (search === "" || `${product.name} ${product.product_id}`.toLowerCase().includes(search) || aliased_products.has(product.product_id))
            && (version === "" || (is_known_version(version) && version_matches(strategy.version_expression, version)))
            && (version_expression === "" || strategy.version_expression === version_expression)
            && (category === "" || strategy.category === category)
            && (maturity === "" || revision.maturity === maturity)
            && (model === "" || authorship.model_id === model)
            && (macos === "" || macos_is_covered(revision, macos));
    };
}

async function find_products_by_alias(database: Database, search: string): Promise<Set<string>> {
    const rows = await database.query<{ product_id: string }>("SELECT product_id FROM product_aliases WHERE position(lower($1) in lower(alias)) > 0", [search]);
    return new Set(rows.map(({ product_id }) => product_id));
}

export async function query_catalog(database: Database, parameters: Query_Parameters): Promise<Catalog_Page> {
    const sort = read_choice(parameters, "sort", Object.keys(SORT_ORDERS)) || "product";
    const page = read_number(parameters, "page", 1, 100_000);
    const page_size = read_number(parameters, "page_size", 25, LARGEST_PAGE);
    const filter = make_filter(parameters, await find_products_by_alias(database, read_text(parameters, "search")));
    const matches = (await load_public_revisions(database, ["approved"])).filter(filter).sort(SORT_ORDERS[sort]);
    return { strategies: await credit_revisions(database, matches.slice((page - 1) * page_size, page * page_size)), total: matches.length, page, page_size };
}

export async function search_products(database: Database, search: string): Promise<{ product_id: string; name: string }[]> {
    return database.query(
        `SELECT p.product_id, p.name FROM products p
         WHERE EXISTS (SELECT 1 FROM strategy_revisions r WHERE r.product_id = p.product_id AND r.security_state = 'approved')
           AND (position(lower($1) in lower(p.name || ' ' || p.product_id)) > 0
                OR EXISTS (SELECT 1 FROM product_aliases a WHERE a.product_id = p.product_id AND position(lower($1) in lower(a.alias)) > 0))
         ORDER BY p.name LIMIT 100`, [search]);
}
