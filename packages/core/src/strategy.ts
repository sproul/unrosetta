import { sha256_hex } from "./canonical_json.ts";
import { check_strategy_policy, ends_with_another_product } from "./policy.ts";
import type { Sealed_Strategy, Strategy_Content } from "./strategy_types.ts";

function strip_revision_id(strategy: Strategy_Content | Sealed_Strategy): Strategy_Content {
    const { revision_id: _revision_id, ...content } = strategy as Sealed_Strategy;
    return content;
}

export function compute_revision_id(strategy: Strategy_Content | Sealed_Strategy): string {
    return sha256_hex(strip_revision_id(strategy));
}

export function seal_strategy(content: Strategy_Content): Sealed_Strategy {
    return { ...content, revision_id: compute_revision_id(content) };
}

/** Checks both the integrity of a revision and its compliance with policy. */
export function check_sealed_strategy(strategy: Sealed_Strategy): string[] {
    return compute_revision_id(strategy) === strategy.revision_id
        ? check_strategy_policy(strip_revision_id(strategy))
        : ["revision_id does not match the content"];
}

/** Substitutions and removals without a replacement change what the user has, so they need explicit consent. */
export function requires_explicit_authorization(strategy: Strategy_Content): boolean {
    return ["alternative_product", "unneeded_software_quarantine"].includes(strategy.category) || strategy.privileges === "admin"
        || ends_with_another_product(strategy);
}
