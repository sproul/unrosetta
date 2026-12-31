/** Diagnostics go to stderr so that stdout stays clean for --json output. */
export function log_ok(message: string): void {
    console.error(`OK ${message}`);
}

export function log_fail(message: string): void {
    console.error(`FAIL ${message}`);
}

/** Error messages in this codebase already start with "FAIL "; foreign ones get the prefix from log_fail. */
export function describe_error(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^FAIL /, "");
}
