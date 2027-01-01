import { STRATEGY_CATEGORIES } from "@unrosetta/core";
import { read_text, SORT_ORDERS, type Catalog_Page, type Query_Parameters } from "./catalog_query.ts";
import type { Credited_Revision } from "./contributors.ts";
import { html, type Markup } from "./html.ts";
import type { Public_Revision, Review_Record } from "./revisions.ts";

const LEVEL_NAMES = { contributor: "contributor", none: "no approved strategies", proven_contributor: "proven contributor" };
const MATURITY_NAMES = { beta: "Beta", ga: "GA" };

function format_time(time: Date | null): string {
    return time ? time.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "never";
}

function format_category(category: string): string {
    return category.replaceAll("_", " ");
}

function format_success_rate({ stats }: Public_Revision): string {
    return stats.total === 0 ? "no data" : `${Math.round((100 * stats.successes) / stats.total)}%`;
}

function format_contributor({ contributor }: Credited_Revision): string {
    return `${contributor.login ?? "anonymous"} (${LEVEL_NAMES[contributor.level]})`;
}

function render_page(title: string, body: Markup): string {
    return html`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} - Unrosetta</title><link rel="stylesheet" href="/static/catalog.css"></head>
<body><header><a href="/">Unrosetta</a> <span>Ways off Rosetta for Intel-only Mac software</span></header><main>${body}</main></body>
</html>`.text;
}

function render_destinations({ strategy }: Public_Revision): Markup[] {
    if (strategy.destinations.length === 0) return [html`none`];
    return strategy.destinations.map(({ name, version_expression, disposition }) =>
        html`<div>${name} <code>${version_expression}</code>${disposition === "existing" ? " (already installed)" : ""}</div>`);
}

function render_row(revision: Credited_Revision): Markup {
    const { strategy, maturity, stats } = revision;
    return html`<tr>
<td><input type="checkbox" name="revision" value="${strategy.revision_id}" aria-label="Compare ${strategy.product.name}"></td>
<td><a href="/strategies/${strategy.revision_id}">${strategy.revision_id.slice(0, 8)}</a></td>
<td>${strategy.product.name}<small>${strategy.product.product_id}</small></td>
<td><code>${strategy.version_expression}</code></td>
<td>${format_category(strategy.category)}</td>
<td>${render_destinations(revision)}</td>
<td><span class="maturity ${maturity}">${MATURITY_NAMES[maturity]}</span></td>
<td class="number">${stats.successes}</td><td class="number">${stats.failures + stats.rolled_back}</td>
<td class="number">${format_success_rate(revision)}</td><td class="number">${stats.independent_successes}</td>
<td>${format_contributor(revision)}</td><td>${strategy.authorship.model_id}</td>
</tr>`;
}

function render_select(name: string, label: string, choices: readonly string[], selected: string): Markup {
    const options = choices.map((choice) => (choice === selected
        ? html`<option value="${choice}" selected>${format_category(choice)}</option>`
        : html`<option value="${choice}">${format_category(choice)}</option>`));
    return html`<label>${label}<select name="${name}"><option value="">any</option>${options}</select></label>`;
}

function render_filters(parameters: Query_Parameters): Markup {
    const text_fields = [["search", "Product"], ["version", "Installed version"], ["version_expression", "Version expression"], ["macos", "macOS"], ["model", "AI model"]]
        .map(([name, label]) => html`<label>${label}<input name="${name}" value="${read_text(parameters, name!)}"></label>`);
    return html`<form class="filters" method="get" action="/">${text_fields}
${render_select("category", "Category", STRATEGY_CATEGORIES, read_text(parameters, "category"))}
${render_select("maturity", "Maturity", ["beta", "ga"], read_text(parameters, "maturity"))}
${render_select("sort", "Sort by", Object.keys(SORT_ORDERS), read_text(parameters, "sort"))}
<button>Search</button></form>`;
}

function render_page_link(parameters: Query_Parameters, page: number, label: string): Markup {
    const query = new URLSearchParams(Object.entries(parameters).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    query.set("page", String(page));
    return html`<a href="/?${query}">${label}</a>`;
}

export function render_catalog(catalog: Catalog_Page, parameters: Query_Parameters, updated_at: Date | null): string {
    const { strategies, total, page, page_size } = catalog;
    const headings = ["", "Strategy", "Product", "Versions", "Category", "Destination", "Maturity", "Successes", "Failures", "Success rate", "Independent", "Contributor", "AI author"]
        .map((heading) => html`<th>${heading}</th>`);
    return render_page("Catalog", html`${render_filters(parameters)}
<p>${total} strategies. Statistics updated ${format_time(updated_at)}; reports are anonymous and unverified.</p>
<form method="get" action="/compare"><div class="scroll"><table><thead><tr>${headings}</tr></thead><tbody>${strategies.map(render_row)}</tbody></table></div>
<button>Compare selected</button></form>
<nav>${page > 1 ? render_page_link(parameters, page - 1, "Previous") : ""} ${page * page_size < total ? render_page_link(parameters, page + 1, "Next") : ""}</nav>`);
}

function render_list(items: string[]): Markup {
    return items.length === 0 ? html`<p>None.</p>` : html`<ul>${items.map((item) => html`<li>${item}</li>`)}</ul>`;
}

function render_facts(revision: Credited_Revision): Markup {
    const { strategy, maturity, security_state, state_reason, stats } = revision;
    const facts: [string, unknown][] = [
        ["Product", `${strategy.product.name} (${strategy.product.product_id})`], ["Versions", strategy.version_expression],
        ["Category", format_category(strategy.category)], ["Destination", render_destinations(revision)],
        ["macOS", `${strategy.macos.min} to ${strategy.macos.max ?? "latest"}`], ["Installation", strategy.installation_methods.map(format_category).join(", ")],
        ["Privileges", strategy.privileges], ["Security", `${security_state}${state_reason ? `: ${state_reason}` : ""}`], ["Maturity", MATURITY_NAMES[maturity]],
        ["Results", `${stats.successes} succeeded, ${stats.failures} failed, ${stats.rolled_back} rolled back, ${stats.interrupted} interrupted`],
        ["Success rate", format_success_rate(revision)], ["Independent installations", stats.independent_successes],
        ["Contributor", format_contributor(revision)], ["AI author", `${strategy.authorship.model_id} with ${strategy.authorship.tool} ${strategy.authorship.tool_version}`],
    ];
    return html`<dl>${facts.map(([name, value]) => html`<dt>${name}</dt><dd>${value}</dd>`)}</dl>`;
}

function render_history(history: Public_Revision[]): Markup[] {
    return history.map(({ strategy, security_state, submitted_at }) =>
        html`<li><a href="/strategies/${strategy.revision_id}">${strategy.revision_id.slice(0, 12)}</a> ${format_time(submitted_at)}, ${security_state}</li>`);
}

function render_reviews(reviews: Review_Record[]): Markup[] {
    return reviews.map(({ stage, passed, findings, reviewer }) => html`<li>${stage}: ${passed ? "passed" : "failed"} (${reviewer}) ${findings.join(" ")}</li>`);
}

export function render_revision(revision: Credited_Revision, history: Public_Revision[], reviews: Review_Record[], updated_at: Date | null): string {
    const { strategy } = revision;
    return render_page(strategy.product.name, html`<h1>${strategy.product.name} <code>${strategy.version_expression}</code></h1>
<p>Revision <code>${strategy.revision_id}</code> of strategy <code>${strategy.strategy_id}</code>. Statistics updated ${format_time(updated_at)}.</p>
${render_facts(revision)}
<h2>Limitations</h2>${render_list(strategy.limitations)}
<h2>Review evidence</h2><p>Automatic review lowers the risk; it does not prove that a strategy is safe.</p><ul>${render_reviews(reviews)}</ul>
<h2>Revision history</h2><ul>${render_history(history)}</ul>
<h2>Declarative contents</h2><pre>${JSON.stringify(strategy, null, 2)}</pre>`);
}

export function render_comparison(revisions: Credited_Revision[]): string {
    const columns = revisions.map((revision) => html`<section><h2><a href="/strategies/${revision.strategy.revision_id}">${revision.strategy.product.name}</a></h2>
${render_facts(revision)}<h3>Limitations</h3>${render_list(revision.strategy.limitations)}</section>`);
    return render_page("Comparison", html`<h1>Comparison</h1><div class="comparison">${columns}</div>`);
}
