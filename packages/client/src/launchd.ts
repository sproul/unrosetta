import { join } from "node:path";
import { list_directory } from "./file_system.ts";
import { layout } from "./layout.ts";
import { read_plist_dictionary } from "./plist.ts";

export type Launchd_Job = { label: string; plist_path: string; program: string | null };

function read_launchd_job(plist_path: string, file_name: string): Launchd_Job {
    const plist = read_plist_dictionary(plist_path);
    const first_argument = Array.isArray(plist?.ProgramArguments) ? plist.ProgramArguments[0] : undefined;
    const program = plist?.Program ?? first_argument;
    const label = typeof plist?.Label === "string" ? plist.Label : file_name.replace(/\.plist$/, "");
    return { label, plist_path, program: typeof program === "string" ? program : null };
}

export function list_launchd_jobs(): Launchd_Job[] {
    return layout.launchd_roots.flatMap((root) => list_directory(root)
        .filter(({ name }) => name.endsWith(".plist"))
        .map(({ name }) => read_launchd_job(join(root, name), name)));
}
