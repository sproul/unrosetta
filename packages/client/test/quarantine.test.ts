import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync } from "node:fs";
import { scan_inventory } from "../src/inventory.ts";
import { find_quarantine_problems, list_quarantine_entries, quarantine_software, recover_unfinished_quarantine, restore_quarantine_entry, save_quarantine_entry, type Quarantine_Request } from "../src/quarantine.ts";
import { make_macho, make_sandbox, snapshot_tree, type Sandbox } from "./sandbox.ts";

function make_request(sandbox: Sandbox, overrides: Partial<Quarantine_Request> = {}): Quarantine_Request {
    return {
        product_id: "bundle:x.tool", name: "Tool", version: "1.0", original_path: sandbox.path("Applications/Tool.app"),
        reason: "test", strategy_id: null, revision_id: null, attempt_id: "attempt", replacement: null, ...overrides,
    };
}
function make_tool(sandbox: Sandbox, version = "1.0"): string {
    return sandbox.write_app("Applications/Tool.app", { bundle_id: "x.tool", version, architectures: ["x86_64"] });
}

test("quarantine then restore is lossless and moves the item out of and back into the inventory", () => {
    const sandbox = make_sandbox();
    const app = make_tool(sandbox);
    chmodSync(app, 0o750);
    const before = snapshot_tree(app);
    const entry = quarantine_software(make_request(sandbox));
    assert.equal(existsSync(app), false);
    assert.deepEqual(find_quarantine_problems(entry), []);
    assert.equal(scan_inventory().length, 0);
    restore_quarantine_entry(entry.entry_id);
    assert.deepEqual(snapshot_tree(app), before);
    assert.equal(lstatSync(app).mode & 0o777, 0o750);
    assert.equal(scan_inventory()[0]!.status, "to_do");
    assert.equal(list_quarantine_entries()[0]!.state, "restored");
});

test("the payload cannot be reached or executed while in quarantine", () => {
    const sandbox = make_sandbox();
    make_tool(sandbox);
    const entry = quarantine_software(make_request(sandbox));
    assert.equal(existsSync(entry.payload_path), false, "sealed container must block traversal");
    assert.ok(!entry.payload_path.endsWith(".app"));
});

test("PATH links and launch agents that point into the software are deactivated and later restored", () => {
    const sandbox = make_sandbox();
    const app = make_tool(sandbox);
    mkdirSync(sandbox.path("intel/bin"), { recursive: true });
    const link = sandbox.path("intel/bin/tool");
    symlinkSync(`${app}/Contents/MacOS/Tool`, link);
    const agent = sandbox.write("home/Library/LaunchAgents/x.tool.plist",
        `<plist><dict><key>Label</key><string>x.tool</string><key>Program</key><string>${app}/Contents/MacOS/Tool</string></dict></plist>`, 0o644);
    const entry = quarantine_software(make_request(sandbox));
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
    assert.equal(existsSync(agent), false);
    assert.equal(entry.references.length, 2);
    restore_quarantine_entry(entry.entry_id);
    assert.equal(readlinkSync(link), `${app}/Contents/MacOS/Tool`);
    assert.ok(existsSync(agent));
});

test("restore refuses to overwrite software that now occupies the original path", () => {
    const sandbox = make_sandbox();
    make_tool(sandbox);
    const entry = quarantine_software(make_request(sandbox));
    make_tool(sandbox, "2.0");
    const native = snapshot_tree(sandbox.path("Applications/Tool.app"));
    assert.throws(() => restore_quarantine_entry(entry.entry_id), /FAIL .*occupied/);
    assert.deepEqual(snapshot_tree(sandbox.path("Applications/Tool.app")), native);
    assert.deepEqual(find_quarantine_problems(entry), []);
});

test("an unmovable source fails with no change at all", () => {
    const sandbox = make_sandbox();
    make_tool(sandbox);
    chmodSync(sandbox.path("Applications"), 0o555);
    assert.throws(() => quarantine_software(make_request(sandbox)), /FAIL .*administrator/);
    chmodSync(sandbox.path("Applications"), 0o755);
    assert.ok(existsSync(sandbox.path("Applications/Tool.app")));
    assert.equal(list_quarantine_entries().filter(({ state }) => state === "quarantined").length, 0);
});

test("symlinked sources and paths inside the state directory are refused", () => {
    const sandbox = make_sandbox();
    const app = make_tool(sandbox);
    symlinkSync(app, sandbox.path("Applications/Alias.app"));
    assert.throws(() => quarantine_software(make_request(sandbox, { original_path: sandbox.path("Applications/Alias.app") })), /FAIL/);
    assert.throws(() => quarantine_software(make_request(sandbox, { original_path: sandbox.path("state") })), /FAIL/);
});

test("a quarantine interrupted before the move is abandoned; one interrupted after it is completed", () => {
    const sandbox = make_sandbox();
    make_tool(sandbox);
    const entry = quarantine_software(make_request(sandbox));
    save_quarantine_entry({ ...entry, state: "pending" });
    recover_unfinished_quarantine();
    assert.equal(list_quarantine_entries()[0]!.state, "quarantined");
    restore_quarantine_entry(entry.entry_id);
    save_quarantine_entry({ ...entry, state: "pending" });
    recover_unfinished_quarantine();
    assert.equal(list_quarantine_entries()[0]!.state, "abandoned");
});

test("an identical copy that appears later is a new actionable item", () => {
    const sandbox = make_sandbox();
    make_tool(sandbox);
    quarantine_software(make_request(sandbox));
    make_tool(sandbox);
    assert.equal(scan_inventory()[0]!.status, "to_do");
});

test("a corrupt manifest entry is fatal, not skipped", () => {
    const sandbox = make_sandbox();
    sandbox.write("state/manifest/bad.json", "{");
    assert.throws(() => list_quarantine_entries(), /FAIL/);
});

test("formula quarantine removes the prefix links and leaves unrelated files alone", () => {
    const sandbox = make_sandbox();
    const keg = sandbox.write_formula("intel", "wget", "1.21");
    const unrelated = sandbox.write("intel/bin/unrelated", make_macho(["x86_64"]));
    const entry = quarantine_software(make_request(sandbox, { original_path: keg, product_id: "brew:formula/wget", name: "wget" }));
    assert.equal(lstatSync(sandbox.path("intel/bin/wget"), { throwIfNoEntry: false }), undefined);
    assert.ok(existsSync(unrelated));
    restore_quarantine_entry(entry.entry_id);
    assert.ok(existsSync(sandbox.path("intel/bin/wget")));
});

test("a restore that was interrupted after the move is completed by the next restore", () => {
    const sandbox = make_sandbox();
    const app = make_tool(sandbox);
    symlinkSync(`${app}/Contents/MacOS/Tool`, sandbox.write("intel/bin/.keep", "").replace(".keep", "tool"));
    const entry = quarantine_software(make_request(sandbox));
    chmodSync(sandbox.path("state/quarantine", entry.entry_id), 0o700);
    renameSync(entry.payload_path, app);
    assert.equal(restore_quarantine_entry(entry.entry_id).state, "restored");
    assert.ok(existsSync(sandbox.path("intel/bin/tool")));
});

test("a native successor at the same path may recreate the links", () => {
    const sandbox = make_sandbox();
    const app = make_tool(sandbox);
    const link = sandbox.write("intel/bin/.keep", "").replace(".keep", "tool");
    symlinkSync(`${app}/Contents/MacOS/Tool`, link);
    const entry = quarantine_software(make_request(sandbox));
    make_tool(sandbox, "2.0");
    symlinkSync(`${app}/Contents/MacOS/Tool`, link);
    assert.deepEqual(find_quarantine_problems(entry), []);
});

test("checking a formula with many links stays fast", () => {
    const sandbox = make_sandbox();
    const keg = sandbox.write_formula("intel", "many", "1.0");
    for (let index = 0; index < 400; index++) symlinkSync(`${keg}/1.0/bin/many`, sandbox.path(`intel/bin/link-${index}`));
    const entry = quarantine_software(make_request(sandbox, { original_path: keg }));
    const started = performance.now();
    find_quarantine_problems(entry);
    assert.ok(performance.now() - started < 500);
});
