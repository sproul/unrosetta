import type { Catalog_Entry } from "./catalog_types.ts";
import type { Strategy_Category } from "./strategy_types.ts";
import { version_specificity } from "./version_expression.ts";

/** Lower is better: keep the user's product if possible, substitute only as a last resort. */
const CATEGORY_PREFERENCE: Record<Strategy_Category, number> = {
    redundant_copy_quarantine: 0,
    native_configuration: 1,
    native_upgrade: 2,
    native_package_replacement: 3,
    homebrew_composite: 4,
    alternative_product: 5,
    unneeded_software_quarantine: 6,
    no_solution: 7,
};
const Z_SCORE_95_PERCENT = 1.96;

/** Lower end of the 95% confidence interval of a success rate, so that small samples score low. */
export function wilson_lower_bound(successes: number, total: number): number {
    if (total === 0) return 0;
    const rate = successes / total;
    const z_squared = Z_SCORE_95_PERCENT ** 2;
    const margin = Z_SCORE_95_PERCENT * Math.sqrt((rate * (1 - rate) + z_squared / (4 * total)) / total);
    return (rate + z_squared / (2 * total) - margin) / (1 + z_squared / total);
}

/** Smaller sorts first; compared position by position. */
function make_sort_key({ strategy, maturity, stats }: Catalog_Entry): number[] {
    return [
        CATEGORY_PREFERENCE[strategy.category],
        maturity === "ga" ? 0 : 1,
        -version_specificity(strategy.version_expression),
        strategy.installation_methods.length,
        strategy.privileges === "user" ? 0 : 1,
        -wilson_lower_bound(stats.independent_successes, stats.independent_successes + stats.total - stats.successes),
        -Date.parse(strategy.created_at),
    ];
}

function compare_sort_keys(a: number[], b: number[]): number {
    const difference = a.map((value, index) => value - b[index]!).find((value) => value !== 0);
    return difference ?? 0;
}

export function rank_strategies(entries: Catalog_Entry[]): Catalog_Entry[] {
    return entries.toSorted((a, b) => compare_sort_keys(make_sort_key(a), make_sort_key(b))
        || a.strategy.revision_id.localeCompare(b.strategy.revision_id));
}
