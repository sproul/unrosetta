import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { describe_item } from "../src/presentation.ts";
import { scan_inventory, type Inventory_Item } from "../src/inventory.ts";
import { read_macho } from "../src/macho.ts";
import { parse_xml_plist } from "../src/plist.ts";
import { make_macho, make_sandbox } from "./sandbox.ts";

function find_item(items: Inventory_Item[], path_suffix: string): Inventory_Item {
    const item = items.find(({ path }) => path.endsWith(path_suffix));
    assert.ok(item, `${path_suffix} is missing from the inventory`);
    return item;
}

test("mach-o headers: thin, universal, signature, scripts and java classes", () => {
    const sandbox = make_sandbox();
    const read = (content: string | Buffer) => read_macho(sandbox.write("probe", content));
    assert.deepEqual(read(make_macho(["x86_64"])), { architectures: ["x86_64"], has_code_signature: true });
    assert.deepEqual(read(make_macho(["x86_64", "arm64"], false)), { architectures: ["x86_64", "arm64"], has_code_signature: false });
    assert.equal(read("#!/bin/sh\n"), null);
    assert.equal(read(""), null);
    assert.equal(read_macho(sandbox.root), null, "a directory");
    execFileSync("/usr/bin/mkfifo", [sandbox.path("pipe")]);
    assert.equal(read_macho(sandbox.path("pipe")), null, "a pipe must not block the scan");
    assert.equal(read(Buffer.from("cafebabe00000041000000000000000000000000", "hex")), null);
});

test("plist parser handles nesting, entities and self-closing tags, and rejects garbage", () => {
    const plist = parse_xml_plist('<plist><dict><key>a</key><array><string>x &amp; y</string><true/><integer>3</integer></array><key>b</key><dict/><key>c</key><string/></dict></plist>');
    assert.deepEqual(plist, { a: ["x & y", true, 3], b: {}, c: "" });
    assert.throws(() => parse_xml_plist("<plist><dict><key>a</key>"), /FAIL/);
});

test("scenario Emacs: a script launcher over Intel siblings is Intel, with the native copy as counterpart", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Emacs-26.3.app", { bundle_id: "org.gnu.Emacs", version: "26.3", architectures: ["x86_64"], script_launcher: true });
    sandbox.write_app("Applications/Emacs.app", { bundle_id: "org.gnu.Emacs", version: "30.2", architectures: ["x86_64", "arm64"] });
    const items = scan_inventory();
    const old = find_item(items, "Emacs-26.3.app");
    assert.equal(old.architecture, "intel");
    assert.equal(old.status, "to_do");
    assert.equal(old.product_id, "bundle:org.gnu.emacs");
    assert.deepEqual(old.native_counterparts.map(({ version }) => version), ["30.2"]);
    assert.equal(find_item(items, "/Emacs.app").status, "native");
});

test("universal apps with an Intel-only helper are flagged, unless an arm64 sibling exists", () => {
    const sandbox = make_sandbox();
    for (const name of ["Helped", "Paired"]) {
        sandbox.write_app(`Applications/${name}.app`, { bundle_id: `x.${name}`, version: "1", architectures: ["arm64"] });
    }
    sandbox.write("Applications/Helped.app/Contents/Helpers/tool", make_macho(["x86_64"]));
    sandbox.write("Applications/Paired.app/Contents/MacOS/Paired-x86_64-10_14", make_macho(["x86_64"]));
    sandbox.write("Applications/Paired.app/Contents/MacOS/Paired-arm64-11", make_macho(["arm64"]));
    const items = scan_inventory();
    assert.deepEqual(find_item(items, "Helped.app").intel_components, ["Contents/Helpers/tool"]);
    assert.deepEqual(find_item(items, "Paired.app").intel_components, []);
});

test("32-bit software and unsigned command line tools are unsupported, not actionable", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Ancient.app", { bundle_id: "x.ancient", version: "1", architectures: ["i386"] });
    sandbox.write("home/bin/homemade", make_macho(["x86_64"], false));
    sandbox.write("home/bin/vendor", make_macho(["x86_64"]));
    const items = scan_inventory();
    assert.equal(find_item(items, "Ancient.app").status, "unsupported");
    assert.match(find_item(items, "homemade").notes.join(), /compiled locally/);
    assert.equal(find_item(items, "homemade").status, "unsupported");
    assert.equal(find_item(items, "vendor").status, "to_do");
});

test("Intel tools installed by version managers are found, with the version from their directory", () => {
    const sandbox = make_sandbox();
    sandbox.write("home/.asdf/installs/nodejs/24.15.0/bin/node", make_macho(["x86_64"]));
    sandbox.write("home/.asdf/installs/nodejs/20.18.1/bin/node", make_macho(["arm64"]));
    const item = find_item(scan_inventory(), "24.15.0/bin/node");
    assert.deepEqual([item.status, item.version, item.product_id], ["to_do", "24.15.0", "cli:node"]);
    assert.deepEqual(item.native_counterparts.map(({ version }) => version), ["20.18.1"]);
});

test("software is labeled with the package manager that installed it, without changing its name", () => {
    const sandbox = make_sandbox();
    sandbox.write("home/.asdf/installs/nodejs/24.15.0/bin/node", make_macho(["x86_64"]));
    sandbox.write("home/bin/vendor", make_macho(["x86_64"]));
    sandbox.write_formula("intel", "wget", "1.21");
    for (const prefix of ["intel", "native"]) {
        const app = sandbox.write_app(`Applications/${prefix}.app`, { bundle_id: `x.${prefix}`, version: "1", architectures: ["x86_64"] });
        sandbox.write(`${prefix}/Caskroom/tool/1/.keep`, "");
        symlinkSync(app, sandbox.path(`${prefix}/Caskroom/tool/1/Tool.app`));
    }
    const cask_tool = sandbox.write("intel/Caskroom/ngrok/3.0/ngrok", make_macho(["x86_64"]));
    sandbox.write("intel/bin/.keep", "");
    symlinkSync(cask_tool, sandbox.path("intel/bin/ngrok"));
    const items = scan_inventory();
    const describe = (suffix: string) => describe_item(find_item(items, suffix));
    assert.match(describe("bin/node"), /node 24\.15\.0 \(asdf\)/);
    assert.match(describe("Cellar/wget"), /wget 1\.21 \(brew\)/);
    assert.match(describe("intel.app"), /intel 1 \(brew\)/);
    assert.match(describe("native.app"), /native 1 \(brew\)/);
    assert.match(describe("3.0/ngrok"), /\(brew\)/);
    assert.doesNotMatch(describe("vendor"), /\((asdf|brew)\)/);
    assert.equal(find_item(items, "bin/node").name, "node");
    assert.equal(find_item(items, "native.app").installation_method, "app_bundle");
});

test("an app without a version is inventoried with an explicit null", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Mystery.app", { bundle_id: "x.mystery", version: null, architectures: ["x86_64"] });
    assert.equal(find_item(scan_inventory(), "Mystery.app").version, null);
});

test("scenario Homebrew: formulae carry dependents and native equivalents; links are not double counted", () => {
    const sandbox = make_sandbox();
    sandbox.write_formula("intel", "openssl", "3.0", { on_request: false });
    sandbox.write_formula("intel", "wget", "1.21", { dependencies: ["openssl"] });
    sandbox.write_formula("native", "wget", "1.24");
    const items = scan_inventory().filter(({ path }) => path.startsWith(sandbox.path("intel")));
    assert.deepEqual(items.map(({ product_id }) => product_id).sort(), ["brew:formula/openssl", "brew:formula/wget"]);
    assert.deepEqual(find_item(items, "openssl").dependents, ["wget"]);
    assert.deepEqual(find_item(items, "wget").native_counterparts.map(({ version }) => version), ["1.24"]);
});

test("an app installed by an Intel cask reports that installation method", () => {
    const sandbox = make_sandbox();
    const app = sandbox.write_app("Applications/Tool.app", { bundle_id: "x.tool", version: "1", architectures: ["x86_64"] });
    sandbox.write("intel/Caskroom/tool/1/.keep", "");
    symlinkSync(app, sandbox.path("intel/Caskroom/tool/1/Tool.app"));
    assert.equal(find_item(scan_inventory(), "Tool.app").installation_method, "homebrew_cask");
});

test("standalone Intel services are listed; services inside an app belong to the app", () => {
    const sandbox = make_sandbox();
    const app = sandbox.write_app("Applications/Tool.app", { bundle_id: "x.tool", version: "1", architectures: ["x86_64"] });
    const daemon = sandbox.write("home/opt/daemon", make_macho(["x86_64"]));
    const write_agent = (label: string, program: string) => sandbox.write(`home/Library/LaunchAgents/${label}.plist`,
        `<plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${program}</string></array></dict></plist>`);
    write_agent("x.daemon", daemon);
    write_agent("x.agent", `${app}/Contents/MacOS/Tool`);
    const items = scan_inventory();
    assert.deepEqual(items.filter(({ kind }) => kind === "service").map(({ name }) => name), ["x.daemon"]);
});
