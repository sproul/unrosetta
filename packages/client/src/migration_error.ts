import type { Failure_Classification } from "@unrosetta/core";

/** An expected way for a migration to stop. The classification is what gets reported; the message stays local. */
export class Migration_Error extends Error {
    readonly classification: Failure_Classification;

    constructor(classification: Failure_Classification, message: string) {
        super(`FAIL ${message}`);
        this.classification = classification;
    }
}
