/** Confirms with the upstream that a source exists, is current, and is what the strategy says it is. */
import { createHash } from "node:crypto";
import { version_matches, type Distribution_Source, type Homebrew_Source, type Https_Zip_Source, type Sealed_Strategy } from "@unrosetta/core";

type Homebrew_Record = {
    disabled?: boolean;
    deprecated?: boolean;
    sha256?: string;
    version?: string;
    versions?: { stable?: string };
    bottle?: { stable?: { files?: Record<string, unknown> } };
};

const HOMEBREW_API = "https://formulae.brew.sh/api";
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const LARGEST_DOWNLOAD_BYTES = 1024 ** 3;

function find_formula_problems(record: Homebrew_Record): string[] {
    const platforms = Object.keys(record.bottle?.stable?.files ?? {});
    return platforms.some((platform) => platform.startsWith("arm64_") || platform === "all") ? [] : ["there is no arm64 bottle"];
}

function find_version_problems(record: Homebrew_Record, strategy: Sealed_Strategy): string[] {
    const version = (record.version ?? record.versions?.stable ?? "").split(",")[0]!;
    const is_expected = strategy.destinations.some(({ disposition, version_expression }) => disposition === "install" && version_matches(version_expression, version));
    return is_expected ? [] : [`the current version ${version} is not one the strategy expects`];
}

async function verify_homebrew_source({ kind, token }: Homebrew_Source, strategy: Sealed_Strategy): Promise<string[]> {
    const type = kind === "homebrew_cask" ? "cask" : "formula";
    const response = await fetch(`${HOMEBREW_API}/${type}/${encodeURIComponent(token)}.json`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.status === 404) return [`${type} ${token} does not exist`];
    if (!response.ok) throw new Error(`FAIL Homebrew answered ${response.status} for ${type} ${token}`);
    const record = await response.json() as Homebrew_Record;
    return [
        ...(record.disabled || record.deprecated ? [`${type} ${token} is deprecated or disabled`] : []),
        ...(kind === "homebrew_cask" && !/^[0-9a-f]{64}$/.test(record.sha256 ?? "") ? [`cask ${token} has no checksum`] : []),
        ...(kind === "homebrew_formula" ? find_formula_problems(record) : []),
        ...find_version_problems(record, strategy),
    ];
}

/** Hashes the download as it streams; nothing is stored or opened. */
async function verify_download({ url, sha256 }: Https_Zip_Source): Promise<string[]> {
    const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.status === 404) return ["the download does not exist"];
    if (!response.ok || !response.body) throw new Error(`FAIL the download answered ${response.status}`);
    const hash = createHash("sha256");
    let received_bytes = 0;
    for await (const chunk of response.body) {
        received_bytes += chunk.length;
        if (received_bytes > LARGEST_DOWNLOAD_BYTES) return ["the download is too large to verify"];
        hash.update(chunk);
    }
    return hash.digest("hex") === sha256 ? [] : ["the download does not match its checksum"];
}

export function verify_source(source: Distribution_Source, strategy: Sealed_Strategy): Promise<string[]> {
    return source.kind === "https_zip" ? verify_download(source) : verify_homebrew_source(source, strategy);
}
