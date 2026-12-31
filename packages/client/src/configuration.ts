import { rmSync } from "node:fs";
import { read_json_file_if_present, write_json_atomically } from "./file_system.ts";
import { state_path } from "./layout.ts";

export type Configuration = {
    server_url: string | null;
    /** Pinned: catalogs and releases signed by any other key are refused. */
    public_key_pem: string | null;
    allow_beta: boolean;
    /** The newest catalog ever accepted, kept apart from the cache so that deleting the cache cannot enable a replay. */
    highest_sequence: number;
};

const DEFAULT_CONFIGURATION: Configuration = { server_url: null, public_key_pem: null, allow_beta: true, highest_sequence: 0 };
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

export function load_configuration(): Configuration {
    return { ...DEFAULT_CONFIGURATION, ...read_json_file_if_present<Partial<Configuration>>(state_path("configuration.json")) };
}

function check_server_url(server_url: string): void {
    const url = URL.parse(server_url);
    if (url?.protocol === "https:" || (url?.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) return;
    throw new Error(`FAIL the server address must use https: ${server_url}`);
}

/** Another server or key numbers its catalogs independently, so the old cache and sequence no longer mean anything. */
export function save_configuration(changes: Partial<Configuration>): void {
    if (changes.server_url) check_server_url(changes.server_url);
    const current = load_configuration();
    const updated = { ...current, ...changes };
    const has_new_authority = updated.server_url !== current.server_url || updated.public_key_pem !== current.public_key_pem;
    if (has_new_authority) rmSync(state_path("catalog.json"), { force: true });
    write_json_atomically(state_path("configuration.json"), { ...updated, ...(has_new_authority ? { highest_sequence: 0 } : {}) });
}
