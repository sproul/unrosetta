import { join } from "node:path";
import { version_matches, type Destination } from "@unrosetta/core";
import type { Inventory_Item } from "./inventory_types.ts";
import { layout } from "./layout.ts";
import { find_applications_by_product_id } from "./scan_bundles.ts";
import { inspect_formula } from "./scan_homebrew.ts";

const FORMULA_PREFIX = "brew:formula/";

function find_installed_copies(product_id: string): Inventory_Item[] {
    if (!product_id.startsWith(FORMULA_PREFIX)) return find_applications_by_product_id(product_id);
    const formula = inspect_formula(join(layout.native_homebrew_prefix, "Cellar", product_id.slice(FORMULA_PREFIX.length)));
    return formula ? [formula] : [];
}

/** Formulae made of scripts have no native code and are fine; an application without any is not proven native. */
function runs_natively({ architecture, kind }: Inventory_Item): boolean {
    return architecture === "native" || architecture === "universal" || (kind === "homebrew_formula" && architecture === "no_native_code");
}

/**
 * Something we just installed must be free of Intel-only parts, because nobody has used it here yet.
 * An existing copy is one the user already relies on, so its unused parts do not disqualify it.
 */
export function find_native_destination({ product_id, version_expression, disposition }: Destination): Inventory_Item | null {
    return find_installed_copies(product_id).find((copy) => runs_natively(copy) && version_matches(version_expression, copy.version)
        && (disposition === "existing" || copy.intel_components.length === 0)) ?? null;
}
