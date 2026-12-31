import { find_inapplicability_reasons, rank_strategies, requires_explicit_authorization, type Catalog_Entry, type Sealed_Strategy, type Strategy_Stats } from "@unrosetta/core";
import { get_macos_version } from "./attempt_log.ts";
import { load_revoked_revision_ids } from "./catalog_cache.ts";
import { load_configuration } from "./configuration.ts";
import { find_discovery_obstacle, list_local_strategies } from "./discovery.ts";
import type { Inventory_Item } from "./inventory_types.ts";
import { find_blockers } from "./preconditions.ts";

export type Resolution_Plan = {
    item: Inventory_Item;
    strategy: Sealed_Strategy | null;
    maturity: "beta" | "ga" | "local";
    stats: Strategy_Stats | null;
    /** Substitutions and removals, where the user ends up with something different. */
    changes_product: boolean;
    blockers: string[];
    alternatives: number;
    /** Whether asking Claude Code could help. */
    can_discover: boolean;
};
type Candidate = { entry: Catalog_Entry; blockers: string[] };

function find_applicable_entries({ product_id, version, installation_method }: Inventory_Item, entries: Catalog_Entry[]): Catalog_Entry[] {
    if (installation_method === null) return [];
    const target = { product_id, version, installation_method, macos_version: get_macos_version() };
    return entries.filter(({ strategy }) => find_inapplicability_reasons(strategy, target).length === 0);
}

function find_entry_blockers(item: Inventory_Item, { strategy, maturity }: Catalog_Entry): string[] {
    const beta_blocker = maturity === "beta" && !load_configuration().allow_beta ? ["Beta strategies are turned off"] : [];
    return [...beta_blocker, ...find_blockers(item, strategy).map(({ message }) => message)];
}

function has_operations({ entry }: Candidate): boolean {
    return entry.strategy.operations.length > 0;
}

/** The best ranked strategy that can run now, or else the best ranked one along with what blocks it. */
function choose_candidate(candidates: Candidate[]): Candidate | undefined {
    return candidates.find((candidate) => has_operations(candidate) && candidate.blockers.length === 0) ?? candidates.find(has_operations) ?? candidates[0];
}

export function plan_resolution(item: Inventory_Item, entries: Catalog_Entry[]): Resolution_Plan {
    const candidates = rank_strategies(find_applicable_entries(item, entries)).map((entry) => ({ entry, blockers: find_entry_blockers(item, entry) }));
    const chosen = choose_candidate(candidates);
    const strategy = chosen?.entry.strategy ?? null;
    return {
        item, strategy, maturity: chosen?.entry.maturity ?? "local", stats: chosen?.entry.stats ?? null, blockers: chosen?.blockers ?? [],
        changes_product: strategy !== null && requires_explicit_authorization(strategy), alternatives: Math.max(0, candidates.length - 1),
        can_discover: (chosen === undefined || !has_operations(chosen)) && find_discovery_obstacle(item) === null,
    };
}

/** Local strategies have no shared evidence and are not Beta: only the user who found them is offered them. */
function make_local_entry(strategy: Sealed_Strategy): Catalog_Entry {
    const no_evidence = { successes: 0, failures: 0, interrupted: 0, rolled_back: 0, total: 0, independent_successes: 0 };
    return { strategy, security_state: "pending", maturity: "ga", stats: no_evidence };
}

/** The shared catalog comes first; strategies discovered on this Mac fill the gaps, unless they were revoked. */
export function make_plan_builder(catalog: Catalog_Entry[]): (item: Inventory_Item) => Resolution_Plan {
    const revoked = load_revoked_revision_ids();
    const local_entries = list_local_strategies().filter(({ revision_id }) => !revoked.has(revision_id)).map(make_local_entry);
    return (item) => {
        const plan = plan_resolution(item, catalog);
        return plan.strategy ? plan : { ...plan_resolution(item, local_entries), maturity: "local", stats: null };
    };
}
