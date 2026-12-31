import type { Sealed_Strategy } from "./strategy_types.ts";

export type Security_State = "approved" | "pending" | "quarantined" | "rejected" | "revoked";
export type Maturity = "beta" | "ga";
export type Attempt_Counts = { successes: number; failures: number; interrupted: number; rolled_back: number; total: number };
export type Strategy_Stats = Attempt_Counts & { independent_successes: number };
export type Catalog_Entry = {
    strategy: Sealed_Strategy; security_state: Security_State; maturity: Maturity; stats: Strategy_Stats;
};

/** Signed as a whole. sequence only grows, so a client can detect replay of an older catalog. */
export type Catalog_Manifest = {
    sequence: number; issued_at: string; expires_at: string; entries: Catalog_Entry[]; revoked_revision_ids: string[];
};
export type Release_Manifest = { version: string; file_name: string; sha256: string; published_at: string };
