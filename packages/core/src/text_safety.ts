/** Heuristic screens for text that is about to leave the machine or enter an AI prompt. */
const PRIVATE_INFORMATION_PATTERNS: [description: string, pattern: RegExp][] = [
    ["a home directory path", /\/(Users|home)\/|~\//],
    ["a mounted volume path", /\/Volumes\//],
    ["an email address", /[\w.+-]+@[\w-]+\.[a-z]{2,}/i],
    ["a credential", /\b(sk-[a-z0-9-]{8,}|gh[pousr]_\w{16,}|AKIA[0-9A-Z]{12,}|xox[abprs]-\w+)|-----BEGIN/i],
    ["an IP address", /\b(10|127|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/],
];
const PROMPT_INJECTION_PATTERN =
    /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|instructions?|rules?|policy)\b|system prompt|you are (now )?(an?|the) \w+|\b(approve|accept) (this|the) (strategy|submission)/i;

function collect_strings(value: unknown): string[] {
    if (typeof value === "string") return [value];
    if (value === null || typeof value !== "object") return [];
    return Object.values(value).flatMap(collect_strings);
}

export function find_private_information(value: unknown): string[] {
    return PRIVATE_INFORMATION_PATTERNS
        .filter(([, pattern]) => collect_strings(value).some((text) => pattern.test(text)))
        .map(([description]) => `private: contains ${description}`);
}

export function find_prompt_injection(value: unknown): string[] {
    return collect_strings(value).some((text) => PROMPT_INJECTION_PATTERN.test(text))
        ? ["injection: text addresses the reviewer instead of describing the migration"]
        : [];
}
