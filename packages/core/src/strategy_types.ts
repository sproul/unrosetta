/** TypeScript view of schema/strategy.schema.json. The JSON Schema is authoritative at run time. */
export const STRATEGY_CATEGORIES = [
    "alternative_product", "homebrew_composite", "native_configuration", "native_package_replacement",
    "native_upgrade", "no_solution", "redundant_copy_quarantine", "unneeded_software_quarantine",
] as const;
export type Strategy_Category = (typeof STRATEGY_CATEGORIES)[number];

export type Installation_Method = "app_bundle" | "homebrew_cask" | "homebrew_formula" | "standalone_cli";
export type Product_Reference = { product_id: string; name: string };
export type Authorship = { kind: "ai"; provider: string; model_id: string; tool: string; tool_version: string };

/** "existing" means a native copy must already be installed; "install" means the strategy installs it. */
export type Destination = Product_Reference & { version_expression: string; disposition: "existing" | "install" };

export type Homebrew_Source = { source_id: string; kind: "homebrew_cask" | "homebrew_formula"; token: string; tap?: string };
export type Https_Zip_Source = {
    source_id: string; kind: "https_zip"; url: string; sha256: string; team_id: string; bundle_name: string;
};
export type Distribution_Source = Homebrew_Source | Https_Zip_Source;

export type Strategy_Operation = { op: "backup_settings" } | { op: "install"; source_id: string } | { op: "quarantine_source" };
export type Precondition = "destination_present" | "no_active_dependents" | "source_not_running" | "source_present";
export type Postcondition = "destination_native" | "settings_preserved" | "source_inactive";

export type Strategy_Content = {
    schema_version: 1;
    strategy_id: string;
    product: Product_Reference;
    version_expression: string;
    category: Strategy_Category;
    macos: { min: string; max: string | null };
    installation_methods: Installation_Method[];
    created_at: string;
    authorship: Authorship;
    destinations: Destination[];
    sources: Distribution_Source[];
    operations: Strategy_Operation[];
    /** Home-relative settings locations that must survive the migration. */
    preserve: string[];
    preconditions: { check: Precondition }[];
    postconditions: { check: Postcondition }[];
    rollback: "none" | "restore_from_quarantine";
    privileges: "admin" | "user";
    limitations: string[];
};

/** An immutable revision: revision_id is the hash of the content. */
export type Sealed_Strategy = Strategy_Content & { revision_id: string };
