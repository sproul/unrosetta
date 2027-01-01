import type { Installation_Method, Observed_Product } from "@unrosetta/core";
import type { Architecture_Class } from "./architecture.ts";

export type Native_Counterpart = Observed_Product & { path: string };

export type Inventory_Item = Observed_Product & {
    /** Stable for a path, so that the GUI and later commands can refer to the same copy. */
    instance_id: string;
    kind: "application" | "command_line_tool" | "homebrew_formula" | "plug_in" | "service";
    path: string;
    /** null when no strategy can address this kind of software. */
    installation_method: Installation_Method | null;
    /** Such as "asdf" or "brew"; null when the software was installed some other way. */
    package_manager: string | null;
    architecture: Architecture_Class;
    intel_components: string[];
    dependencies: string[];
    dependents: string[];
    native_counterparts: Native_Counterpart[];
    status: "native" | "to_do" | "unsupported";
    notes: string[];
};
