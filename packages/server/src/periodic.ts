import { setTimeout as sleep } from "node:timers/promises";
import { describe_error, log_fail, log_ok } from "@unrosetta/core";

/** Repeats a job until the process is asked to stop. A failed run is logged and tried again later. */
export async function run_periodically(name: string, interval_ms: number, job: () => Promise<void>): Promise<void> {
    const controller = new AbortController();
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => controller.abort());
    log_ok(`${name} started`);
    while (!controller.signal.aborted) {
        await job().catch((error) => log_fail(`${name}: ${describe_error(error)}`));
        await sleep(interval_ms, undefined, { signal: controller.signal }).catch(() => undefined);
    }
    log_ok(`${name} stopped`);
}
