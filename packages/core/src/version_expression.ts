/**
 * Version expressions: "*", "2.*", "3.1.4", ">=2.0 <3.0". Semantics are documented in docs/strategies.md.
 * Unknown versions match nothing, not even "*". A match is never an authorization to execute.
 */
import { compare_versions, is_known_version, parse_version, type Parsed_Version } from "./version.ts";

type Comparator = { operator: ">=" | ">" | "<=" | "<"; operand: Parsed_Version };
type Parsed_Expression =
    | { kind: "any" }
    | { kind: "exact"; version: Parsed_Version }
    | { kind: "prefix"; version: Parsed_Version }
    | { kind: "range"; comparators: Comparator[] };

const LONGEST_EXPRESSION = 100;
const EXACT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const PREFIX_PATTERN = /^(\d+(?:\.\d+)*)\.\*$/;
const COMPARATOR_PATTERN = /^(>=|<=|>|<)([A-Za-z0-9][A-Za-z0-9._+-]*)$/;

function parse_comparator(term: string): Comparator | null {
    const match = COMPARATOR_PATTERN.exec(term);
    if (!match) return null;
    const operand = parse_version(match[2]!);
    return operand.scheme === "opaque" ? null : { operator: match[1] as Comparator["operator"], operand };
}

function range_is_satisfiable(comparators: Comparator[]): boolean {
    const lower_bounds = comparators.filter(({ operator }) => operator.startsWith(">"));
    const upper_bounds = comparators.filter(({ operator }) => operator.startsWith("<"));
    return lower_bounds.every((lower) => upper_bounds.every((upper) => {
        const ordering = compare_versions(lower.operand, upper.operand);
        return ordering === -1 || (ordering === 0 && lower.operator === ">=" && upper.operator === "<=");
    }));
}

function parse_version_expression(expression: string): Parsed_Expression | null {
    if (expression.length > LONGEST_EXPRESSION) return null;
    if (expression === "*") return { kind: "any" };
    const prefix = PREFIX_PATTERN.exec(expression);
    if (prefix) return { kind: "prefix", version: parse_version(prefix[1]!) };
    if (EXACT_PATTERN.test(expression)) return { kind: "exact", version: parse_version(expression) };
    const comparators = expression.split(" ").map(parse_comparator);
    if (!comparators.every((comparator) => comparator !== null) || !range_is_satisfiable(comparators)) return null;
    return { kind: "range", comparators };
}

function require_version_expression(expression: string): Parsed_Expression {
    const parsed = parse_version_expression(expression);
    if (!parsed) throw new Error(`FAIL invalid version expression ${JSON.stringify(expression)}`);
    return parsed;
}

export function is_valid_version_expression(expression: string): boolean {
    return parse_version_expression(expression) !== null;
}

function matches_prefix(prefix: Parsed_Version, version: Parsed_Version): boolean {
    return prefix.scheme === version.scheme
        && prefix.components.every((component, index) => component === (version.components[index] ?? 0));
}

/** "<3.0" also excludes 3.0-beta1: a prerelease of the bound belongs to the excluded release. */
function is_prerelease_of(version: Parsed_Version, release: Parsed_Version): boolean {
    return version.prerelease !== null && release.prerelease === null
        && compare_versions({ ...version, raw: release.raw, prerelease: null }, release) === 0;
}

function satisfies_comparator(version: Parsed_Version, { operator, operand }: Comparator): boolean {
    const ordering = compare_versions(version, operand);
    if (ordering === undefined) return false;
    switch (operator) {
        case "<": return ordering < 0 && !is_prerelease_of(version, operand);
        case "<=": return ordering <= 0;
        case ">": return ordering > 0;
        case ">=": return ordering >= 0;
    }
}

export function version_matches(expression: string, version: string | null): boolean {
    const parsed_expression = require_version_expression(expression);
    if (!is_known_version(version)) return false;
    const parsed_version = parse_version(version);
    switch (parsed_expression.kind) {
        case "any": return true;
        case "exact": return compare_versions(parsed_expression.version, parsed_version) === 0;
        case "prefix": return matches_prefix(parsed_expression.version, parsed_version);
        case "range": return parsed_expression.comparators.every((comparator) => satisfies_comparator(parsed_version, comparator));
    }
}

/** Higher is more specific: * < 2.* < range < 2.1.* < 2.1.0.* < exact. */
export function version_specificity(expression: string): number {
    const parsed = require_version_expression(expression);
    switch (parsed.kind) {
        case "any": return 0;
        case "exact": return 100;
        case "prefix": return Math.min(parsed.version.components.length * 10, 90);
        case "range": return 15;
    }
}
