import { sha256_hex } from "@unrosetta/core";
import type { Inventory_Item } from "./inventory_types.ts";

type Item_Description = Pick<Inventory_Item, "architecture" | "kind" | "name" | "path" | "product_id" | "version"> & Partial<Inventory_Item>;

function get_status(architecture: Inventory_Item["architecture"]): Inventory_Item["status"] {
    switch (architecture) {
        case "intel": return "to_do";
        case "unsupported": return "unsupported";
        default: return "native";
    }
}

export function make_inventory_item(description: Item_Description): Inventory_Item {
    return {
        instance_id: sha256_hex(description.path).slice(0, 12),
        installation_method: null, intel_components: [], dependencies: [], dependents: [], native_counterparts: [],
        status: get_status(description.architecture),
        notes: description.architecture === "unsupported" ? ["32-bit or PowerPC code cannot run on this Mac, with or without Rosetta."] : [],
        ...description,
    };
}
