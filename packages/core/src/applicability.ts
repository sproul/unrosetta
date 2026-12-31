import type { Installation_Method, Strategy_Content } from "./strategy_types.ts";
import { compare_versions, parse_version } from "./version.ts";
import { version_matches } from "./version_expression.ts";

export type Migration_Target = {
    product_id: string; version: string | null; installation_method: Installation_Method; macos_version: string;
};

function macos_is_supported({ min, max }: Strategy_Content["macos"], macos_version: string): boolean {
    const current = parse_version(macos_version);
    const reaches_minimum = (compare_versions(current, parse_version(min)) ?? -1) >= 0;
    return reaches_minimum && (max === null || version_matches(`${max}.*`, macos_version)
        || compare_versions(current, parse_version(max)) === -1);
}

/** An empty list means the strategy applies. Applicability alone never authorizes execution. */
export function find_inapplicability_reasons(strategy: Strategy_Content, target: Migration_Target): string[] {
    const reasons: string[] = [];
    if (strategy.product.product_id !== target.product_id) reasons.push("it is for another product");
    if (!version_matches(strategy.version_expression, target.version)) {
        reasons.push(`version ${target.version ?? "unknown"} does not match ${strategy.version_expression}`);
    }
    if (!strategy.installation_methods.includes(target.installation_method)) {
        reasons.push(`it does not cover installation method ${target.installation_method}`);
    }
    if (!macos_is_supported(strategy.macos, target.macos_version)) reasons.push(`it does not support macOS ${target.macos_version}`);
    return reasons;
}
