/**
 * Deterministic security policy. The client runs it before executing anything, the server before
 * reviewing, and the signer again before signing. AI review can never override a violation.
 */
import { check_strategy_schema } from "./schema_validator.ts";
import type { Distribution_Source, Postcondition, Strategy_Category, Strategy_Content } from "./strategy_types.ts";
import { find_private_information, find_prompt_injection } from "./text_safety.ts";
import { is_valid_version_expression } from "./version_expression.ts";

export const APPROVED_TAPS = { homebrew_cask: "homebrew/cask", homebrew_formula: "homebrew/core" } as const;
const APPROVED_DOWNLOAD_HOSTS = new Set(["github.com"]);

const SETTINGS_ROOTS = ["Library/Application Support/", "Library/Containers/", "Library/Preferences/", ".config/"];
const HOME_DOTFILE = /^\.[a-z0-9_-]+(\.d)?(\/|$)/;
const SENSITIVE_SETTINGS = /(^|\/)(\.ssh|\.gnupg|\.aws|\.netrc|\.kube|\.docker|\.config\/(gh|gcloud)|keychains?|cookies|login data)(\/|$)/i;

type Category_Rule = { keeps_product?: true; installs: boolean; quarantines: boolean; postconditions: Postcondition[] };
const CATEGORY_RULES: Record<Strategy_Category, Category_Rule | null> = {
    alternative_product: { installs: true, quarantines: true, postconditions: ["destination_native", "source_inactive"] },
    homebrew_composite: null,
    native_configuration: null,
    native_package_replacement: { installs: true, quarantines: true, postconditions: ["destination_native", "source_inactive"] },
    native_upgrade: { keeps_product: true, installs: true, quarantines: true, postconditions: ["destination_native", "source_inactive"] },
    no_solution: { installs: false, quarantines: false, postconditions: [] },
    redundant_copy_quarantine: { keeps_product: true, installs: false, quarantines: true, postconditions: ["destination_native", "source_inactive"] },
    unneeded_software_quarantine: { installs: false, quarantines: true, postconditions: ["source_inactive"] },
};

function check_download_url(url_text: string): string[] {
    const url = URL.parse(url_text);
    if (!url || url.protocol !== "https:") return ["source: downloads must use https"];
    if (url.username || url.password || url.port) return ["source: download url must not carry credentials or a port"];
    return APPROVED_DOWNLOAD_HOSTS.has(url.hostname) ? [] : [`source: download host ${url.hostname} is not approved`];
}

function check_source(source: Distribution_Source): string[] {
    if (source.kind === "https_zip") return check_download_url(source.url);
    return source.tap === undefined || source.tap === APPROVED_TAPS[source.kind] ? [] : [`source: tap ${source.tap} is not approved`];
}

function check_settings_path(path: string): string[] {
    const has_unsafe_segment = path.split("/").some((segment) => ["", ".", ".."].includes(segment));
    const is_under_known_root = SETTINGS_ROOTS.some((root) => path.startsWith(root)) || HOME_DOTFILE.test(path);
    return has_unsafe_segment || !is_under_known_root || SENSITIVE_SETTINGS.test(path) || /\p{C}/u.test(path)
        ? [`settings path ${JSON.stringify(path)} is not allowed`]
        : [];
}

function check_operation_order(strategy: Strategy_Content): string[] {
    const quarantine_index = strategy.operations.findIndex(({ op }) => op === "quarantine_source");
    const install_index = strategy.operations.findIndex(({ op }) => op === "install");
    const backup_index = strategy.operations.findLastIndex(({ op }) => op === "backup_settings");
    const violations: string[] = [];
    if (install_index >= 0 && (quarantine_index < 0 || quarantine_index > install_index)) {
        violations.push("order: the source must be in quarantine before anything is installed");
    }
    if (backup_index > 0) violations.push("order: backup_settings must come first");
    if (strategy.preserve.length > 0 && backup_index < 0) violations.push("order: preserve requires backup_settings");
    return violations;
}

function check_operations_fit_category(strategy: Strategy_Content, rule: Category_Rule): string[] {
    const count = (op: string) => strategy.operations.filter((operation) => operation.op === op).length;
    const violations: string[] = [];
    if (rule.installs ? count("install") === 0 && !uses_only_existing_destinations(strategy) : count("install") > 0) {
        violations.push(`category: ${strategy.category} has the wrong install operations`);
    }
    if (count("quarantine_source") !== (rule.quarantines ? 1 : 0)) {
        violations.push(`category: ${strategy.category} has the wrong quarantine operations`);
    }
    const rollback = rule.quarantines ? "restore_from_quarantine" : "none";
    if (strategy.rollback !== rollback) violations.push(`category: ${strategy.category} requires rollback ${rollback}`);
    return violations;
}

function uses_only_existing_destinations(strategy: Strategy_Content): boolean {
    return strategy.destinations.length > 0 && strategy.destinations.every(({ disposition }) => disposition === "existing");
}

export function ends_with_another_product({ destinations, product }: Strategy_Content): boolean {
    return destinations.some(({ product_id }) => product_id !== product.product_id);
}

function check_category_requirements(strategy: Strategy_Content): string[] {
    const rule = CATEGORY_RULES[strategy.category];
    if (!rule) return [`category: ${strategy.category} has no trusted operations in this version`];
    const declared = new Set(strategy.postconditions.map(({ check }) => check));
    const required = [...rule.postconditions, ...(strategy.preserve.length > 0 ? ["settings_preserved" as const] : [])];
    const violations = required.filter((check) => !declared.has(check)).map((check) => `postcondition: ${check} is required`);
    if (required.includes("destination_native") && strategy.destinations.length === 0) violations.push("destination: at least one is required");
    if (strategy.category === "alternative_product" && strategy.limitations.length === 0) {
        violations.push("limitations: a substitution must state how the products differ");
    }
    if (rule.keeps_product && ends_with_another_product(strategy)) violations.push(`destination: ${strategy.category} must end with the same product`);
    return [...violations, ...check_operations_fit_category(strategy, rule)];
}

function check_source_references(strategy: Strategy_Content): string[] {
    const declared = new Set(strategy.sources.map(({ source_id }) => source_id));
    const used = new Set(strategy.operations.flatMap((operation) => (operation.op === "install" ? [operation.source_id] : [])));
    const violations = [...used].filter((id) => !declared.has(id)).map((id) => `source: install uses undeclared source ${id}`);
    if (declared.size !== strategy.sources.length) violations.push("source: duplicate source_id");
    if ([...declared].some((id) => !used.has(id))) violations.push("source: declared but never installed");
    const installs_destination = strategy.destinations.some(({ disposition }) => disposition === "install");
    if (installs_destination !== used.size > 0) violations.push("source: installs do not agree with the destinations");
    return violations;
}

function check_version_expressions(strategy: Strategy_Content): string[] {
    return [strategy, ...strategy.destinations]
        .filter(({ version_expression }) => !is_valid_version_expression(version_expression))
        .map(({ version_expression }) => `version_expression ${JSON.stringify(version_expression)} is invalid`);
}

/** Returns every violation; an empty list is necessary, but not sufficient, for execution or publication. */
export function check_strategy_policy(candidate: unknown): string[] {
    const schema_violations = check_strategy_schema(candidate);
    if (schema_violations.length > 0) return schema_violations;
    const strategy = candidate as Strategy_Content;
    return [
        ...check_version_expressions(strategy),
        ...strategy.sources.flatMap(check_source),
        ...strategy.preserve.flatMap(check_settings_path),
        ...check_source_references(strategy),
        ...check_operation_order(strategy),
        ...check_category_requirements(strategy),
        ...find_private_information(strategy),
        ...find_prompt_injection(strategy),
    ];
}
