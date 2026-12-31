import { check_attempt_completion_schema, check_attempt_start_schema } from "./schema_validator.ts";
import type { Authorship, Destination, Postcondition, Product_Reference, Strategy_Category } from "./strategy_types.ts";
import { find_private_information } from "./text_safety.ts";

/** version is null when it could not be determined; it is never left out. */
export type Observed_Product = Product_Reference & { version: string | null };
export type Attempt_Outcome = "failure" | "interrupted" | "rolled_back" | "success";
export type Failure_Classification = "install_failed" | "interrupted" | "needs_admin" | "precondition_failed"
    | "quarantine_failed" | "unknown" | "user_declined" | "verification_failed";
export type Verification_Result = { check: Postcondition; passed: boolean };

export type Attempt_Start = {
    attempt_id: string;
    parent_attempt_id: string | null;
    attempt_role: "composite_parent" | "constituent" | "single";
    strategy_id: string | null;
    revision_id: string | null;
    category: Strategy_Category;
    strategy_authorship: Authorship;
    macos_version: string;
    client_version: string;
    architecture: "arm64";
    source: Observed_Product;
    /** Empty means that no replacement is intended. */
    intended_destinations: Destination[];
    started_at: string;
};

export type Attempt_Completion = {
    completed_at: string;
    outcome: Attempt_Outcome;
    /** Empty means that no native destination was observed. */
    actual_destinations: Observed_Product[];
    verification: Verification_Result[];
    failure_classification: Failure_Classification | null;
    rollback_result: "failed" | "not_attempted" | "not_needed" | "restored";
};

export function check_attempt_start(record: unknown): string[] {
    const violations = check_attempt_start_schema(record);
    if (violations.length > 0) return violations;
    const { attempt_role, parent_attempt_id } = record as Attempt_Start;
    const role_agrees_with_parent = (attempt_role === "constituent") === (parent_attempt_id !== null);
    return [...(role_agrees_with_parent ? [] : ["only a constituent attempt has a parent"]), ...find_private_information(record)];
}

export function check_attempt_completion(record: unknown): string[] {
    const violations = check_attempt_completion_schema(record);
    if (violations.length > 0) return violations;
    const { outcome, verification, failure_classification } = record as Attempt_Completion;
    const is_verified = verification.length > 0 && verification.every(({ passed }) => passed);
    if (outcome === "success" && !is_verified) violations.push("a success needs passing verification");
    if ((outcome === "success") !== (failure_classification === null)) violations.push("failure_classification must be set exactly when the attempt did not succeed");
    return [...violations, ...find_private_information(record)];
}
