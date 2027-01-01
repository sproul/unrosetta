/** Where things live on this Mac. Tests point every location at a temporary directory. */
import { readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Layout = {
    home: string;
    applications_directory: string;
    application_roots: string[];
    plug_in_roots: string[];
    command_line_roots: string[];
    /** Directories laid out as VERSION/bin/TOOL. */
    version_manager_roots: string[];
    /** Everything below these directories was installed by the named package manager. */
    package_manager_roots: Record<string, string[]>;
    launchd_roots: string[];
    intel_homebrew_prefix: string;
    native_homebrew_prefix: string;
    state_directory: string;
    use_spotlight: boolean;
};

const INTEL_HOMEBREW_PREFIX = "/usr/local";
const NATIVE_HOMEBREW_PREFIX = "/opt/homebrew";
const PLUG_IN_DIRECTORIES = ["Audio/Plug-Ins", "Internet Plug-Ins", "PreferencePanes", "QuickLook", "Screen Savers", "Services"];

/** asdf and mise keep one directory per plugin; the others manage a single language. */
function find_version_manager_roots(home: string): string[] {
    const plugin_roots = [".asdf/installs", ".local/share/mise/installs"].map((name) => join(home, name)).filter((path) => existsSync(path))
        .flatMap((path) => readdirSync(path).map((plugin) => join(path, plugin)));
    return [...plugin_roots, ...[".nvm/versions/node", ".pyenv/versions", ".rbenv/versions"].map((name) => join(home, name))];
}

function find_package_manager_roots(home: string): Record<string, string[]> {
    const roots = {
        asdf: [".asdf/installs"], cargo: [".cargo/bin"], go: ["go/bin"], mise: [".local/share/mise/installs"],
        nvm: [".nvm/versions"], pyenv: [".pyenv/versions"], rbenv: [".rbenv/versions"],
    };
    const home_roots = Object.fromEntries(Object.entries(roots).map(([manager, names]) => [manager, names.map((name) => join(home, name))]));
    return { ...home_roots, brew: [INTEL_HOMEBREW_PREFIX, NATIVE_HOMEBREW_PREFIX].flatMap((prefix) => [join(prefix, "Caskroom"), join(prefix, "Cellar")]) };
}

function make_default_layout(home: string): Layout {
    return {
        home,
        applications_directory: "/Applications",
        application_roots: ["/Applications", join(home, "Applications"), join(home, "Downloads"), join(home, "Desktop")],
        plug_in_roots: ["/Library", join(home, "Library")].flatMap((library) => PLUG_IN_DIRECTORIES.map((name) => join(library, name))),
        command_line_roots: ["/usr/local/bin", "/usr/local/sbin", ...["bin", ".local/bin", ".cargo/bin", "go/bin"].map((name) => join(home, name))],
        version_manager_roots: find_version_manager_roots(home),
        package_manager_roots: find_package_manager_roots(home),
        launchd_roots: [join(home, "Library/LaunchAgents"), "/Library/LaunchAgents", "/Library/LaunchDaemons"],
        intel_homebrew_prefix: INTEL_HOMEBREW_PREFIX,
        native_homebrew_prefix: NATIVE_HOMEBREW_PREFIX,
        state_directory: join(home, "Library/Application Support/Unrosetta"),
        use_spotlight: true,
    };
}

export const layout: Layout = make_default_layout(homedir());

export function configure_layout(overrides: Partial<Layout>): void {
    Object.assign(layout, overrides);
}

export function state_path(...parts: string[]): string {
    return join(layout.state_directory, ...parts);
}
