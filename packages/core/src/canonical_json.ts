import { createHash } from "node:crypto";

function sort_keys_recursively(value: unknown): unknown {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("FAIL canonical json cannot hold a non-finite number");
    if (Array.isArray(value)) return value.map(sort_keys_recursively);
    if (value === null || typeof value !== "object") return value;
    const sorted_entries = Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, entry]) => [key, sort_keys_recursively(entry)]);
    return Object.fromEntries(sorted_entries);
}

/** One byte representation per value, so that hashes and signatures do not depend on key order. */
export function canonical_json(value: unknown): string {
    return JSON.stringify(sort_keys_recursively(value));
}

export function sha256_hex(value: unknown): string {
    return createHash("sha256").update(canonical_json(value)).digest("hex");
}
