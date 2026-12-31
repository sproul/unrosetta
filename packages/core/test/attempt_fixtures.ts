import { randomUUID } from "node:crypto";
import type { Attempt_Completion, Attempt_Start } from "../src/attempt.ts";

const AUTHORSHIP = { kind: "ai", provider: "anthropic", model_id: "claude-opus-5-6", tool: "claude-code", tool_version: "2.1.358" } as const;

export function make_start(overrides: Partial<Attempt_Start> = {}): Attempt_Start {
    return {
        attempt_id: randomUUID(), parent_attempt_id: null, attempt_role: "single",
        strategy_id: "0197b3a0-0000-7000-8000-000000000003", revision_id: "a".repeat(64),
        category: "native_upgrade", strategy_authorship: AUTHORSHIP,
        macos_version: "27.2.1", client_version: "0.1.0", architecture: "arm64",
        source: { product_id: "bundle:org.gnome.meld", name: "Meld", version: "3.21.0.osx3" },
        intended_destinations: [{ product_id: "bundle:org.gnome.meld", name: "Meld", version_expression: ">=3.22 <4", disposition: "install" }],
        started_at: "2026-12-30T10:00:00.000Z",
        ...overrides,
    };
}

export function make_completion(overrides: Partial<Attempt_Completion> = {}): Attempt_Completion {
    return {
        completed_at: "2026-12-30T10:05:00.000Z", outcome: "success",
        actual_destinations: [{ product_id: "bundle:org.gnome.meld", name: "Meld", version: "3.22.3" }],
        verification: [{ check: "destination_native", passed: true }],
        failure_classification: null, rollback_result: "not_needed",
        ...overrides,
    };
}
