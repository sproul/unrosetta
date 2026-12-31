/**
 * Version parsing and comparison. Three schemes are recognized:
 *   numeric  1.2.3, v1.2, 1.2-beta1, 1.24.5_1 (Homebrew revision), 1.1.1w (unordered qualifier)
 *   date     2024.3, 2024-01-15, 20240115
 *   opaque   anything else that is a known string (HEAD-abc123); only equality is defined
 * Versions of different schemes are never ordered relative to each other.
 */
export type Parsed_Version = {
    raw: string;
    scheme: "numeric" | "date" | "opaque";
    components: number[];
    prerelease: { stage: number; number: number } | null;
    homebrew_revision: number;
    unordered_qualifier: string;
};

export type Ordering = -1 | 0 | 1;

const PRERELEASE_STAGES: Record<string, number> = { dev: 0, a: 1, alpha: 1, b: 2, beta: 2, pre: 3, preview: 3, rc: 4 };
const NAMED_PRERELEASE = /^[-.]?(dev|alpha|beta|preview|pre|rc)[-.]?(\d{0,9})$/i;
const LETTER_PRERELEASE = /^(a|b)(\d{1,9})$/i;
const LARGEST_COMPONENT_DIGITS = 15;

export function is_known_version(version: string | null): version is string {
    return version !== null && version.trim() !== "" && version.toLowerCase() !== "unknown";
}

function make_opaque_version(raw: string): Parsed_Version {
    return { raw, scheme: "opaque", components: [], prerelease: null, homebrew_revision: 0, unordered_qualifier: "" };
}

function parse_calendar_date(text: string): number[] | null {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    if (!match) return null;
    const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
    return is_plausible_year(year) && month >= 1 && month <= 12 && day >= 1 && day <= 31 ? [year, month, day] : null;
}

function is_plausible_year(value: number): boolean {
    return value >= 1990 && value <= 2099;
}

function parse_qualifier(suffix: string): Pick<Parsed_Version, "prerelease" | "homebrew_revision" | "unordered_qualifier"> {
    const revision = /^_(\d{1,9})$/.exec(suffix);
    if (revision) return { prerelease: null, homebrew_revision: Number(revision[1]), unordered_qualifier: "" };
    const prerelease = NAMED_PRERELEASE.exec(suffix) ?? LETTER_PRERELEASE.exec(suffix);
    if (!prerelease) return { prerelease: null, homebrew_revision: 0, unordered_qualifier: suffix };
    const stage = PRERELEASE_STAGES[prerelease[1]!.toLowerCase()]!;
    return { prerelease: { stage, number: Number(prerelease[2] || 0) }, homebrew_revision: 0, unordered_qualifier: "" };
}

export function parse_version(raw: string): Parsed_Version {
    const text = raw.replace(/^[vV](?=\d)/, "").replace(/\+.*$/, "");
    const calendar_components = parse_calendar_date(text);
    if (calendar_components) {
        return { ...make_opaque_version(raw), scheme: "date", components: calendar_components };
    }
    const match = /^(\d+(?:\.\d+)*)(.*)$/.exec(text);
    if (!match) return make_opaque_version(raw);
    const digit_groups = match[1]!.split(".");
    if (digit_groups.some((group) => group.length > LARGEST_COMPONENT_DIGITS)) return make_opaque_version(raw);
    const components = digit_groups.map(Number);
    const scheme = is_plausible_year(components[0]!) ? "date" : "numeric";
    return { raw, scheme, components, ...parse_qualifier(match[2]!) };
}

function compare_numbers(a: number, b: number): Ordering {
    return a < b ? -1 : a > b ? 1 : 0;
}

function compare_components(a: number[], b: number[]): Ordering {
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
        const ordering = compare_numbers(a[index] ?? 0, b[index] ?? 0);
        if (ordering !== 0) return ordering;
    }
    return 0;
}

function compare_prereleases(a: Parsed_Version["prerelease"], b: Parsed_Version["prerelease"]): Ordering {
    if (!a || !b) return compare_numbers(a ? 0 : 1, b ? 0 : 1);
    return compare_numbers(a.stage, b.stage) || compare_numbers(a.number, b.number);
}

/** Returns undefined when no trustworthy ordering exists; callers must treat that as "does not match". */
export function compare_versions(a: Parsed_Version, b: Parsed_Version): Ordering | undefined {
    if (a.raw === b.raw) return 0;
    if (a.scheme !== b.scheme || a.scheme === "opaque") return undefined;
    const ordering = compare_components(a.components, b.components);
    if (ordering !== 0) return ordering;
    if (a.unordered_qualifier !== b.unordered_qualifier) return undefined;
    return compare_prereleases(a.prerelease, b.prerelease) || compare_numbers(a.homebrew_revision, b.homebrew_revision);
}
