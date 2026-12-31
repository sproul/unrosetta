import { readFileSync } from "node:fs";
import { seal_strategy, type Catalog_Entry, type Sealed_Strategy } from "@unrosetta/core";
import { scan_inventory, type Inventory_Item } from "../src/inventory.ts";

export function load_strategy(name: string, overrides: object = {}): Sealed_Strategy {
    const path = new URL(`../../../fixtures/strategies/${name}.json`, import.meta.url);
    return seal_strategy({ ...JSON.parse(readFileSync(path, "utf8")), ...overrides });
}

export function make_catalog_entry(strategy: Sealed_Strategy, overrides: Partial<Catalog_Entry> = {}): Catalog_Entry {
    return {
        strategy, security_state: "approved", maturity: "ga",
        stats: { successes: 0, failures: 0, interrupted: 0, rolled_back: 0, total: 0, independent_successes: 0 }, ...overrides,
    };
}

export function find_scanned_item(product_id: string): Inventory_Item {
    const item = scan_inventory().find((candidate) => candidate.product_id === product_id && candidate.architecture === "intel");
    if (!item) throw new Error(`FAIL ${product_id} is not in the inventory`);
    return item;
}
