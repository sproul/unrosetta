import { require_command_output, run_command } from "./command_runner.ts";
import { is_inside, resolve_real_path } from "./file_system.ts";

/** ps shows how a program was started, for every user; paths may be links and names may lack a path. */
function list_started_programs(): string[] {
    return require_command_output("/bin/ps", ["-axo", "comm="]).split("\n")
        .filter((command) => command.startsWith("/")).map((command) => resolve_real_path(command) ?? command);
}

/** lsof shows the executables and libraries that are really mapped, but only for the current user's processes. */
function list_mapped_files(): string[] {
    const { stdout } = run_command("/usr/sbin/lsof", ["-nP", "-w", "-d", "txt", "-Fn"]);
    return stdout.split("\n").filter((line) => line.startsWith("n/")).map((line) => line.slice(1));
}

let known_files: Set<string> | null = null;

/** Many plans share one listing; the engine asks for a new one before it acts. */
export function forget_running_software(): void {
    known_files = null;
}

export function software_is_running(path: string): boolean {
    known_files ??= new Set([...list_started_programs(), ...list_mapped_files()]);
    return [...known_files].some((file) => is_inside(file, path));
}
