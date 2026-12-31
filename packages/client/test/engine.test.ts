import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { check_attempt_completion, check_attempt_start } from "@unrosetta/core";
import { with_exclusive_lock } from "../src/exclusive_lock.ts";
import { list_attempts, type Attempt_Record } from "../src/attempt_log.ts";
import { execute_strategy, recover_interrupted_attempts } from "../src/engine.ts";
import { modes } from "../src/modes.ts";
import { list_quarantine_entries, restore_quarantine_entry } from "../src/quarantine.ts";
import { scan_inventory } from "../src/inventory.ts";
import { make_macho, make_sandbox, OK_RESULT, snapshot_tree, type Architecture_Name, type Sandbox } from "./sandbox.ts";
import { find_scanned_item, load_strategy } from "./strategies.ts";

const MELD = "bundle:org.gnome.meld";

function run_strategy(product_id: string, strategy: ReturnType<typeof load_strategy>, approval = strategy.revision_id): Attempt_Record {
    return execute_strategy(find_scanned_item(product_id), strategy, approval);
}
function add_native_brew(sandbox: Sandbox, on_install: () => void): void {
    sandbox.write("native/bin/brew", "#!/bin/sh\n");
    sandbox.on_command((file, args) => {
        if (file !== "/usr/bin/arch" || !args.includes("install")) return undefined;
        on_install();
        return OK_RESULT;
    });
}
function make_meld_sandbox(installed: { version: string; architectures: Architecture_Name[] }): Sandbox {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Meld.app", { bundle_id: "org.gnome.meld", version: "3.21.0.osx3", architectures: ["x86_64"] });
    sandbox.write("home/Library/Preferences/org.gnome.meld.plist", "settings", 0o600);
    add_native_brew(sandbox, () => sandbox.write_app("Applications/Meld.app", { bundle_id: "org.gnome.meld", ...installed }));
    return sandbox;
}
function assert_well_formed(attempt: Attempt_Record): void {
    assert.deepEqual(check_attempt_start(attempt.start), []);
    assert.deepEqual(check_attempt_completion(attempt.completion), []);
}

test("scenario Emacs: quarantines 26.3, installs nothing, records both versions", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Emacs-26.3.app", { bundle_id: "org.gnu.Emacs", version: "26.3", architectures: ["x86_64"], script_launcher: true });
    const native = sandbox.write_app("Applications/Emacs.app", { bundle_id: "org.gnu.Emacs", version: "30.2", architectures: ["x86_64", "arm64"] });
    const before = snapshot_tree(native);
    const attempt = run_strategy("bundle:org.gnu.emacs", load_strategy("emacs"));
    assert_well_formed(attempt);
    assert.equal(attempt.completion!.outcome, "success");
    assert.equal(attempt.start.source.version, "26.3");
    assert.deepEqual(attempt.completion!.actual_destinations.map(({ version }) => version), ["30.2"]);
    assert.deepEqual(snapshot_tree(native), before);
    assert.ok(!sandbox.commands.flat().includes("install"));
    assert.equal(list_quarantine_entries()[0]!.replacement!.version, "30.2");
    assert.deepEqual(scan_inventory().map(({ status }) => status), ["native"]);
});

test("scenario Meld: a native upgrade preserves the original and the settings, and pins the trusted source", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    const attempt = run_strategy(MELD, load_strategy("meld"));
    assert_well_formed(attempt);
    assert.equal(attempt.completion!.outcome, "success");
    assert.equal(attempt.completion!.actual_destinations[0]!.version, "3.22.3");
    assert.deepEqual(sandbox.commands.find((command) => command.includes("install")),
        ["/usr/bin/arch", "-arm64", sandbox.path("native/bin/brew"), "install", "--cask", "homebrew/cask/meld"]);
    assert.equal(readFileSync(sandbox.path("state/attempts", attempt.start.attempt_id, "settings/Library/Preferences/org.gnome.meld.plist"), "utf8"), "settings");
});

for (const [name, installed] of [
    ["an Intel build", { version: "3.22.3", architectures: ["x86_64"] }],
    ["an unexpected version", { version: "9.0", architectures: ["arm64"] }],
] as [string, { version: string; architectures: Architecture_Name[] }][]) {
    test(`scenario Meld: installing ${name} rolls back to the untouched original`, () => {
        const sandbox = make_meld_sandbox(installed);
        const before = snapshot_tree(sandbox.path("Applications/Meld.app"));
        const attempt = run_strategy(MELD, load_strategy("meld"));
        assert_well_formed(attempt);
        assert.equal(attempt.completion!.outcome, "rolled_back");
        assert.equal(attempt.completion!.failure_classification, "verification_failed");
        assert.equal(attempt.completion!.rollback_result, "restored");
        assert.deepEqual(snapshot_tree(sandbox.path("Applications/Meld.app")), before);
        assert.equal(list_quarantine_entries().filter(({ state }) => state === "quarantined").length, 1, "the failed install is kept, not deleted");
    });
}

test("scenario Meld: native main executable with an Intel runtime component is not accepted", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    sandbox.on_command((_file, args) => {
        if (args.includes("install")) sandbox.write("Applications/Meld.app/Contents/Resources/lib/_gtk.so", make_macho(["x86_64"]));
        return undefined;
    });
    assert.equal(run_strategy(MELD, load_strategy("meld")).completion!.outcome, "rolled_back");
});

test("a failed installer restores the original", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    sandbox.on_command((_file, args) => (args.includes("install") ? { exit_code: 1, stdout: "", stderr: "no network" } : undefined));
    const attempt = run_strategy(MELD, load_strategy("meld"));
    assert.equal(attempt.completion!.failure_classification, "install_failed");
    assert.equal(attempt.completion!.rollback_result, "restored");
    assert.equal(find_scanned_item(MELD).version, "3.21.0.osx3");
});

test("scenario AWS VPN Client: administrator work is deferred before anything changes", () => {
    const sandbox = make_sandbox();
    const app = sandbox.write_app("Applications/AWS VPN Client/AWS VPN Client.app", { bundle_id: "com.amazonaws.acvc.osx", version: "5.2.1", architectures: ["x86_64"] });
    const before = snapshot_tree(app);
    const attempt = run_strategy("bundle:com.amazonaws.acvc.osx", load_strategy("aws_vpn_client"));
    assert_well_formed(attempt);
    assert.equal(attempt.completion!.outcome, "failure");
    assert.equal(attempt.completion!.failure_classification, "needs_admin");
    assert.equal(attempt.completion!.rollback_result, "not_needed");
    assert.deepEqual(snapshot_tree(app), before);
});

test("scenario SizeUp: substitutes the installed Rectangle and records source and destination", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("home/Downloads/SizeUp.app", { bundle_id: "com.irradiatedsoftware.SizeUp", version: "1.7.4", architectures: ["x86_64", "i386"] });
    sandbox.write_app("Applications/Rectangle.app", { bundle_id: "com.knollsoft.Rectangle", version: "0.93", architectures: ["x86_64", "arm64"] });
    const attempt = run_strategy("bundle:com.irradiatedsoftware.sizeup", load_strategy("sizeup"));
    assert.equal(attempt.completion!.outcome, "success");
    assert.equal(attempt.completion!.actual_destinations[0]!.name, "Rectangle");
    assert.ok(!sandbox.commands.flat().includes("install"));
});

test("scenario Homebrew: replaces a formula, and refuses one that others still need", () => {
    const sandbox = make_sandbox();
    sandbox.write_formula("intel", "wget", "1.21");
    add_native_brew(sandbox, () => sandbox.write_formula("native", "wget", "1.24.5"));
    const attempt = run_strategy("brew:formula/wget", load_strategy("homebrew_wget"));
    assert.equal(attempt.completion!.outcome, "success");
    assert.equal(existsSync(sandbox.path("intel/Cellar/wget")), false);
    const other = make_sandbox();
    other.write_formula("intel", "wget", "1.21");
    other.write_formula("intel", "consumer", "1.0", { dependencies: ["wget"] });
    other.write_formula("native", "wget", "1.24.5");
    const refused = run_strategy("brew:formula/wget", load_strategy("homebrew_wget"));
    assert.equal(refused.completion!.failure_classification, "precondition_failed");
    assert.ok(existsSync(other.path("intel/Cellar/wget")));
});

test("execution needs approval of exactly this revision, and is impossible in a dry run", () => {
    make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    assert.throws(() => run_strategy(MELD, load_strategy("meld"), "another-revision"), /FAIL .*approv/);
    modes.dry_run = true;
    assert.throws(() => run_strategy(MELD, load_strategy("meld")), /FAIL .*dry run/);
    modes.dry_run = false;
    assert.equal(list_attempts().length, 0);
});

test("tampered, policy-violating and inapplicable strategies never start", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    const strategies = [
        { ...load_strategy("meld"), version_expression: "*" },
        load_strategy("meld", { preserve: [".ssh/id_rsa"] }),
        load_strategy("meld", { version_expression: "2.*" }),
    ];
    for (const strategy of strategies) {
        assert.equal(run_strategy(MELD, strategy).completion!.failure_classification, "precondition_failed");
    }
    assert.ok(!sandbox.commands.flat().includes("install"));
});

test("running software is not moved", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    sandbox.on_command((file) => (file === "/bin/ps" ? { ...OK_RESULT, stdout: `${sandbox.path("Applications/Meld.app/Contents/MacOS/Meld")}\n` } : undefined));
    assert.equal(run_strategy(MELD, load_strategy("meld")).completion!.failure_classification, "precondition_failed");
});

test("a crash during installation is recovered by the next run", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    const attempt = run_strategy(MELD, load_strategy("meld"));
    renameSync(sandbox.path("Applications/Meld.app"), sandbox.path("elsewhere"));
    const journal = sandbox.path("state/attempts", `${attempt.start.attempt_id}.json`);
    sandbox.write(`state/attempts/${attempt.start.attempt_id}.json`, JSON.stringify({ ...JSON.parse(readFileSync(journal, "utf8")), completion: null }));
    recover_interrupted_attempts();
    const [recovered] = list_attempts();
    assert_well_formed(recovered!);
    assert.equal(recovered!.completion!.outcome, "interrupted");
    assert.equal(recovered!.completion!.rollback_result, "restored");
    assert.equal(find_scanned_item(MELD).version, "3.21.0.osx3");
});

test("an unmovable source is reported as needing an administrator", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    chmodSync(sandbox.path("Applications"), 0o555);
    const attempt = run_strategy(MELD, load_strategy("meld"));
    chmodSync(sandbox.path("Applications"), 0o755);
    assert.equal(attempt.completion!.failure_classification, "needs_admin");
});

test("restoring after a success returns the software to the actionable inventory", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Emacs-26.3.app", { bundle_id: "org.gnu.Emacs", version: "26.3", architectures: ["x86_64"] });
    sandbox.write_app("Applications/Emacs.app", { bundle_id: "org.gnu.Emacs", version: "30.2", architectures: ["arm64"] });
    run_strategy("bundle:org.gnu.emacs", load_strategy("emacs"));
    restore_quarantine_entry(list_quarantine_entries()[0]!.entry_id);
    assert.equal(find_scanned_item("bundle:org.gnu.emacs").status, "to_do");
});

function reopen_attempt(sandbox: Sandbox, attempt: Attempt_Record): void {
    sandbox.write(`state/attempts/${attempt.start.attempt_id}.json`, JSON.stringify({ ...attempt, completion: null }));
}

test("a crash in the middle of a rollback never takes the original away again", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    const app = sandbox.path("Applications/Meld.app");
    const before = snapshot_tree(app);
    const attempt = run_strategy(MELD, load_strategy("meld"));
    const [entry] = list_quarantine_entries();
    renameSync(app, sandbox.path("elsewhere"));
    chmodSync(sandbox.path("state/quarantine", entry!.entry_id), 0o700);
    renameSync(entry!.payload_path, app);
    reopen_attempt(sandbox, attempt);
    recover_interrupted_attempts();
    assert.deepEqual(snapshot_tree(app), before);
    assert.equal(list_attempts()[0]!.completion!.rollback_result, "restored");
});

test("an error while verifying still rolls back and closes the attempt", () => {
    const sandbox = make_sandbox();
    sandbox.write_formula("intel", "wget", "1.21");
    add_native_brew(sandbox, () => {
        sandbox.write_formula("native", "wget", "1.24.5");
        sandbox.write("native/Cellar/wget/1.24.5/INSTALL_RECEIPT.json", "{");
    });
    const attempt = run_strategy("brew:formula/wget", load_strategy("homebrew_wget"));
    assert.equal(attempt.completion!.rollback_result, "restored");
    assert_well_formed(attempt);
    assert.ok(existsSync(sandbox.path("intel/bin/wget")));
});

test("settings that are links to a dotfiles folder are backed up by content", () => {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Emacs-26.3.app", { bundle_id: "org.gnu.Emacs", version: "26.3", architectures: ["x86_64"] });
    sandbox.write_app("Applications/Emacs.app", { bundle_id: "org.gnu.Emacs", version: "30.2", architectures: ["arm64"] });
    sandbox.write("home/dotfiles/.emacs", "one");
    sandbox.write("home/dotfiles/emacs.d/init.el", "two");
    symlinkSync("dotfiles/.emacs", sandbox.path("home/.emacs"));
    symlinkSync("dotfiles/emacs.d", sandbox.path("home/.emacs.d"));
    const attempt = run_strategy("bundle:org.gnu.emacs", load_strategy("emacs"));
    assert.equal(attempt.completion!.outcome, "success");
    assert.equal(readFileSync(sandbox.path("state/attempts", attempt.start.attempt_id, "settings/.emacs.d/init.el"), "utf8"), "two");
});

test("a cask that Homebrew already records is a blocker, because brew would silently do nothing", () => {
    const sandbox = make_meld_sandbox({ version: "3.22.3", architectures: ["arm64"] });
    mkdirSync(sandbox.path("native/Caskroom/meld/3.21"), { recursive: true });
    const attempt = run_strategy(MELD, load_strategy("meld"));
    assert.equal(attempt.completion!.failure_classification, "precondition_failed");
    assert.match(attempt.local_message!, /already/);
});

test("a formula in use is recognized through its link and through open files", () => {
    for (const reply of [
        { file: "/bin/ps", make_output: (sandbox: Sandbox) => `${sandbox.path("intel/bin/wget")}\n` },
        { file: "/usr/sbin/lsof", make_output: (sandbox: Sandbox) => `p1\nn${sandbox.path("intel/Cellar/wget/1.21/bin/wget")}\n` },
    ]) {
        const sandbox = make_sandbox();
        sandbox.write_formula("intel", "wget", "1.21");
        sandbox.write_formula("native", "wget", "1.24.5");
        sandbox.on_command((file) => (file === reply.file ? { ...OK_RESULT, stdout: reply.make_output(sandbox) } : undefined));
        const attempt = run_strategy("brew:formula/wget", load_strategy("homebrew_wget"));
        assert.match(attempt.local_message ?? "", /running/, reply.file);
    }
});

test("the lock excludes others, and a leftover lock file does not", () => {
    const sandbox = make_sandbox();
    sandbox.write("state/lock", "");
    with_exclusive_lock(() => assert.throws(() => with_exclusive_lock(() => undefined), /FAIL another/));
    assert.equal(with_exclusive_lock(() => 7), 7);
});
