import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { run_cli } from "../src/commands.ts";
import { load_configuration } from "../src/configuration.ts";
import { write_json_atomically } from "../src/file_system.ts";
import { modes } from "../src/modes.ts";
import { make_sandbox, type Sandbox } from "./sandbox.ts";
import { load_strategy } from "./strategies.ts";

type Reply = { exit_code: number; text: string; json: any };

async function run(argv: string[], answer = false): Promise<Reply & { questions: string[] }> {
    const lines: string[] = [];
    const questions: string[] = [];
    const exit_code = await run_cli(argv, { print: (line) => lines.push(line), confirm: async (question) => { questions.push(question); return answer; } });
    modes.dry_run = false;
    const text = lines.join("\n");
    return { exit_code, text, questions, json: argv.includes("--json") && exit_code !== 2 ? JSON.parse(text) : null };
}

/** An Emacs 26.3 beside a native 30.2, and a strategy that was discovered earlier on this Mac. */
function make_emacs_mac(): Sandbox {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Emacs-26.3.app", { bundle_id: "org.gnu.Emacs", version: "26.3", architectures: ["x86_64"], script_launcher: true });
    sandbox.write_app("Applications/Emacs.app", { bundle_id: "org.gnu.Emacs", version: "30.2", architectures: ["arm64"] });
    const strategy = load_strategy("emacs");
    write_json_atomically(sandbox.path("state/strategies", `${strategy.revision_id}.json`), strategy);
    return sandbox;
}
const old_emacs = (sandbox: Sandbox) => existsSync(sandbox.path("Applications/Emacs-26.3.app"));

test("inventory and plan are read-only and available as JSON", async () => {
    const sandbox = make_emacs_mac();
    const inventory = await run(["inventory", "--json"]);
    assert.deepEqual(inventory.json.map((item: any) => item.version).sort(), ["26.3", "30.2"]);
    const plan = await run(["plan", "--json"]);
    assert.equal(plan.json[0].strategy.category, "redundant_copy_quarantine");
    assert.deepEqual(plan.json[0].blockers, []);
    assert.match((await run(["plan"])).text, /Emacs 26\.3/);
    assert.ok(old_emacs(sandbox));
});

test("resolve asks first; no means no change", async () => {
    const sandbox = make_emacs_mac();
    const refused = await run(["resolve"]);
    assert.equal(refused.questions.length, 1);
    assert.match(refused.questions[0]!, /Emacs 26\.3/);
    assert.ok(old_emacs(sandbox));
    await run(["resolve"], true);
    assert.ok(!old_emacs(sandbox));
});

test("the GUI path: approve one revision, inspect the overview, restore", async () => {
    const sandbox = make_emacs_mac();
    const [plan] = (await run(["plan", "--json"])).json;
    const wrong = await run(["resolve", plan.item.instance_id, "--approve", "0".repeat(64), "--json"]);
    assert.equal(wrong.exit_code, 2);
    assert.ok(old_emacs(sandbox));
    const [attempt] = (await run(["resolve", plan.item.instance_id, "--approve", plan.strategy.revision_id, "--json"])).json;
    assert.equal(attempt.completion.outcome, "success");
    const overview = (await run(["overview", "--json"])).json;
    assert.equal(overview.plans.length, 0);
    assert.equal(overview.quarantine[0].entry.state, "quarantined");
    assert.deepEqual(overview.quarantine[0].problems, []);
    await run(["restore", overview.quarantine[0].entry.entry_id]);
    assert.ok(old_emacs(sandbox));
    assert.equal((await run(["overview", "--json"])).json.plans.length, 1);
});

test("a dry run changes nothing even when approved", async () => {
    const sandbox = make_emacs_mac();
    const reply = await run(["resolve", "--dry-run"], true);
    assert.equal(reply.exit_code, 0);
    assert.equal(reply.questions.length, 0);
    assert.ok(old_emacs(sandbox));
});

test("wrong usage and unknown items fail with exit code 2", async () => {
    make_emacs_mac();
    for (const argv of [["frobnicate"], ["plan", "nope"], ["restore"], ["inventory", "--evil"], ["configure", "--server", "http://x.example"]]) {
        assert.equal((await run(argv)).exit_code, 2, argv.join(" "));
    }
    assert.match((await run([])).text, /Usage/);
});

test("commands without a dry run refuse the option instead of ignoring it", async () => {
    make_emacs_mac();
    for (const argv of [["restore", "x"], ["sync"], ["contribute", "x"], ["discover", "x"], ["configure", "--beta", "off"]]) {
        assert.equal((await run([...argv, "--dry-run"])).exit_code, 2, argv[0]);
    }
    assert.equal(load_configuration().allow_beta, true);
});
