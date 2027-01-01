/** A disposable fake Mac: temp directories, synthetic Mach-O files, and a scripted command runner. */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { command_runner, type Command_Result } from "../src/command_runner.ts";
import { configure_layout } from "../src/layout.ts";
import { forget_running_software } from "../src/running_software.ts";
import { modes } from "../src/modes.ts";

export type Architecture_Name = "arm64" | "i386" | "x86_64";
const CPU_TYPES: Record<Architecture_Name, number> = { arm64: 0x0100000c, i386: 7, x86_64: 0x01000007 };
const LC_CODE_SIGNATURE = 0x1d;

function make_thin_macho(architecture: Architecture_Name, is_signed: boolean): Buffer {
    const is_64_bit = architecture !== "i386";
    const header_size = is_64_bit ? 32 : 28;
    const image = Buffer.alloc(header_size + 16);
    image.writeUInt32LE(is_64_bit ? 0xfeedfacf : 0xfeedface, 0);
    image.writeUInt32LE(CPU_TYPES[architecture], 4);
    image.writeUInt32LE(2, 12);
    image.writeUInt32LE(is_signed ? 1 : 0, 16);
    image.writeUInt32LE(is_signed ? 16 : 0, 20);
    if (is_signed) {
        image.writeUInt32LE(LC_CODE_SIGNATURE, header_size);
        image.writeUInt32LE(16, header_size + 4);
    }
    return image;
}

export function make_macho(architectures: Architecture_Name[], is_signed = true): Buffer {
    const slices = architectures.map((architecture) => make_thin_macho(architecture, is_signed));
    if (slices.length === 1) return slices[0]!;
    const header = Buffer.alloc(8 + 20 * slices.length);
    header.writeUInt32BE(0xcafebabe, 0);
    header.writeUInt32BE(slices.length, 4);
    let offset = header.length;
    slices.forEach((slice, index) => {
        header.writeUInt32BE(CPU_TYPES[architectures[index]!], 8 + 20 * index);
        header.writeUInt32BE(offset, 8 + 20 * index + 8);
        header.writeUInt32BE(slice.length, 8 + 20 * index + 12);
        offset += slice.length;
    });
    return Buffer.concat([header, ...slices]);
}

export type Command_Handler = (file: string, args: string[]) => Command_Result | undefined;
export type Sandbox = {
    root: string;
    commands: string[][];
    path: (...parts: string[]) => string;
    write: (relative_path: string, content: string | Buffer, mode?: number) => string;
    write_app: (relative_path: string, app: App_Description) => string;
    write_formula: (prefix: "intel" | "native", name: string, version: string, options?: Formula_Options) => string;
    on_command: (handler: Command_Handler) => void;
};
type App_Description = { bundle_id: string; version: string | null; architectures: Architecture_Name[]; script_launcher?: boolean };
type Formula_Options = { dependencies?: string[]; on_request?: boolean };

function make_info_plist({ bundle_id, version }: App_Description, name: string): string {
    const version_entry = version === null ? "" : `<key>CFBundleShortVersionString</key><string>${version}</string>`;
    return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle_id}</string>`
        + `<key>CFBundleName</key><string>${name}</string><key>CFBundleExecutable</key><string>${name}</string>${version_entry}</dict></plist>`;
}

export const OK_RESULT: Command_Result = { exit_code: 0, stdout: "", stderr: "" };

function make_writer(root: string): Sandbox["write"] {
    return (relative_path, content, mode = 0o755) => {
        const path = join(root, relative_path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
        chmodSync(path, mode);
        return path;
    };
}

function make_app_writer(root: string, write: Sandbox["write"]): Sandbox["write_app"] {
    return (relative_path, app) => {
        const name = basename(relative_path, ".app").replace(/-[\d.]+$/, "");
        write(`${relative_path}/Contents/Info.plist`, make_info_plist(app, name), 0o644);
        write(`${relative_path}/Contents/MacOS/${name}`, app.script_launcher ? "#!/usr/bin/ruby\n" : make_macho(app.architectures));
        if (app.script_launcher) write(`${relative_path}/Contents/MacOS/${name}-x86_64-10_14`, make_macho(app.architectures));
        return join(root, relative_path);
    };
}

function make_formula_writer(root: string, write: Sandbox["write"]): Sandbox["write_formula"] {
    return (prefix, name, version, { dependencies = [], on_request = true } = {}) => {
        const keg = `${prefix}/Cellar/${name}/${version}`;
        write(`${keg}/bin/${name}`, make_macho([prefix === "intel" ? "x86_64" : "arm64"]));
        write(`${keg}/INSTALL_RECEIPT.json`, JSON.stringify({
            installed_on_request: on_request, source: { tap: "homebrew/core" },
            runtime_dependencies: dependencies.map((full_name) => ({ full_name })),
        }), 0o644);
        mkdirSync(join(root, prefix, "bin"), { recursive: true });
        mkdirSync(join(root, prefix, "opt"), { recursive: true });
        if (!existsSync(join(root, prefix, "bin", name))) {
            symlinkSync(`../Cellar/${name}/${version}/bin/${name}`, join(root, prefix, "bin", name));
            symlinkSync(`../Cellar/${name}/${version}`, join(root, prefix, "opt", name));
        }
        return join(root, prefix, "Cellar", name);
    };
}

function install_scripted_runner(commands: string[][], handlers: Command_Handler[]): void {
    command_runner.run = (file, args) => {
        commands.push([file, ...args]);
        for (const handler of handlers) {
            const result = handler(file, args);
            if (result) return result;
        }
        if (basename(file) === "sw_vers") return { ...OK_RESULT, stdout: "27.2.1\n" };
        return ["lsof", "ps"].includes(basename(file)) || basename(file) === "lsregister" ? OK_RESULT : { exit_code: 1, stdout: "", stderr: `unexpected command ${file}` };
    };
}

export function make_sandbox(): Sandbox {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "unrosetta-test-")));
    const directories = ["Applications", "home/Downloads", "home/Library/LaunchAgents", "intel", "native", "plugins", "state"];
    for (const directory of directories) mkdirSync(join(root, directory), { recursive: true });
    configure_layout({
        home: join(root, "home"),
        applications_directory: join(root, "Applications"),
        application_roots: [join(root, "Applications"), join(root, "home/Downloads")],
        plug_in_roots: [join(root, "plugins")],
        command_line_roots: [join(root, "intel/bin"), join(root, "home/bin")],
        version_manager_roots: [join(root, "home/.asdf/installs/nodejs")],
        package_manager_roots: { asdf: [join(root, "home/.asdf/installs")], brew: ["intel/Caskroom", "intel/Cellar", "native/Caskroom", "native/Cellar"].map((name) => join(root, name)) },
        launchd_roots: [join(root, "home/Library/LaunchAgents")],
        intel_homebrew_prefix: join(root, "intel"),
        native_homebrew_prefix: join(root, "native"),
        state_directory: join(root, "state"),
        use_spotlight: false,
    });
    modes.dry_run = false;
    forget_running_software();
    const commands: string[][] = [];
    const handlers: Command_Handler[] = [];
    install_scripted_runner(commands, handlers);
    const write = make_writer(root);
    return {
        root, commands, write,
        path: (...parts) => join(root, ...parts),
        write_app: make_app_writer(root, write),
        write_formula: make_formula_writer(root, write),
        on_command: (handler) => handlers.unshift(handler),
    };
}

/** Every regular file and symlink under a directory, for before/after comparisons. */
export function snapshot_tree(directory: string): Record<string, string> {
    const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
    return Object.fromEntries(entries.filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .map((path): [string, string] => [path.slice(directory.length), readFileSync(path).toString("base64")])
        .toSorted(([a], [b]) => (a < b ? -1 : 1)));
}
