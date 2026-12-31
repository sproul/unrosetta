/** The only place that starts processes. Arguments are always passed as a list, never through a shell. */
import { spawnSync } from "node:child_process";
import { homedir, userInfo } from "node:os";

export type Command_Result = { exit_code: number; stdout: string; stderr: string };
export type Command_Options = {
    timeout_ms?: number;
    environment?: Record<string, string>;
    /** Only Claude Code needs this, for the user's own sign-in; everything else gets a minimal environment. */
    inherits_environment?: boolean;
    working_directory?: string;
    input?: string;
};

const DEFAULT_TIMEOUT_MS = 60_000;
const LARGEST_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Keeps settings such as HOMEBREW_BOTTLE_DOMAIN in the user's shell from redirecting a trusted source. */
function make_minimal_environment(): Record<string, string> {
    return { HOME: homedir(), USER: userInfo().username, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" };
}

function run_process(file: string, args: string[], options: Command_Options = {}): Command_Result {
    const result = spawnSync(file, args, {
        encoding: "utf8",
        timeout: options.timeout_ms ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: LARGEST_OUTPUT_BYTES,
        env: { ...(options.inherits_environment ? process.env : make_minimal_environment()), ...options.environment },
        cwd: options.working_directory,
        input: options.input ?? "",
    });
    if (result.error) return { exit_code: -1, stdout: result.stdout ?? "", stderr: result.error.message };
    return { exit_code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

/** Tests replace run with a scripted version. */
export const command_runner: { run: (file: string, args: string[], options?: Command_Options) => Command_Result } = { run: run_process };

export function run_command(file: string, args: string[], options?: Command_Options): Command_Result {
    return command_runner.run(file, args, options);
}

export function require_command_output(file: string, args: string[], options?: Command_Options): string {
    const { exit_code, stdout, stderr } = run_command(file, args, options);
    if (exit_code !== 0) throw new Error(`FAIL ${file} exited with ${exit_code}: ${stderr.trim().slice(-500)}`);
    return stdout;
}
