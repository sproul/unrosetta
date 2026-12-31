/** The locally cached catalog. The signature is verified on every load, not just on download. */
import { check_sealed_strategy, log_fail, open_envelope, type Catalog_Entry, type Catalog_Manifest } from "@unrosetta/core";
import { load_configuration, save_configuration } from "./configuration.ts";
import { read_json_file_if_present, write_json_atomically } from "./file_system.ts";
import { state_path } from "./layout.ts";

function is_expired({ expires_at }: Catalog_Manifest): boolean {
    return !(Date.parse(expires_at) > Date.now());
}

function open_catalog(envelope: unknown): Catalog_Manifest {
    const { public_key_pem, highest_sequence } = load_configuration();
    if (!public_key_pem) throw new Error("FAIL no catalog signing key is configured");
    const manifest = open_envelope<Catalog_Manifest>("manifest", envelope, public_key_pem);
    if (manifest.sequence < highest_sequence) {
        throw new Error(`FAIL catalog ${manifest.sequence} is older than ${highest_sequence}, which was already accepted`);
    }
    return manifest;
}

export function accept_catalog_envelope(envelope: unknown): Catalog_Manifest {
    const manifest = open_catalog(envelope);
    if (is_expired(manifest)) throw new Error("FAIL the server sent an expired catalog");
    write_json_atomically(state_path("catalog.json"), envelope);
    save_configuration({ highest_sequence: manifest.sequence });
    return manifest;
}

/** Even a signed entry must satisfy this client's own policy. */
function is_trusted_entry({ strategy, security_state }: Catalog_Entry, revoked: Set<string>): boolean {
    if (security_state !== "approved" || revoked.has(strategy.revision_id)) return false;
    const violations = check_sealed_strategy(strategy);
    if (violations.length > 0) log_fail(`ignored catalog strategy ${strategy.revision_id}: ${violations.join("; ")}`);
    return violations.length === 0;
}

function load_cached_manifest(): Catalog_Manifest | null {
    const envelope = read_json_file_if_present<unknown>(state_path("catalog.json"));
    return envelope === null ? null : open_catalog(envelope);
}

/** An expired catalog offers nothing, because it may lack a revocation; the rest of the client keeps working. */
export function load_trusted_catalog(): Catalog_Entry[] {
    const manifest = load_cached_manifest();
    if (manifest === null) return [];
    if (is_expired(manifest)) {
        log_fail("the catalog has expired; run: unrosetta sync");
        return [];
    }
    const revoked = new Set(manifest.revoked_revision_ids);
    return manifest.entries.filter((entry) => is_trusted_entry(entry, revoked));
}

/** A revocation stays in force after the catalog that announced it has expired. */
export function load_revoked_revision_ids(): Set<string> {
    return new Set(load_cached_manifest()?.revoked_revision_ids);
}
