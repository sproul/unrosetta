import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { describe_error, log_fail, log_ok } from "@unrosetta/core";
import { describe_account, sign_in } from "./account.ts";
import { list_attempts, type Attempt_Record } from "./attempt_log.ts";
import { load_configuration, save_configuration } from "./configuration.ts";
import { discover_strategy, find_discovery_obstacle } from "./discovery.ts";
import { execute_strategy } from "./engine.ts";
import { scan_inventory, type Inventory_Item } from "./inventory.ts";
import { modes } from "./modes.ts";
import { check_quarantine, make_overview, make_plans } from "./overview.ts";
import { describe_attempt, describe_item, describe_overview, describe_plan, describe_quarantine } from "./presentation.ts";
import { restore_quarantine_entry } from "./quarantine.ts";
import type { Resolution_Plan } from "./resolver.ts";
import { with_exclusive_lock } from "./exclusive_lock.ts";
import { contribute_attempt, fetch_account, report_attempts, reserve_discovery, sign_out, sync_catalog } from "./server_client.ts";
import { download_update } from "./updates.ts";

export type Console = { print: (line: string) => void; confirm: (question: string) => Promise<boolean> };
type Options = { json?: boolean; "dry-run"?: boolean; approve?: string; server?: string; "public-key"?: string; beta?: string };
type Context = Console & { argument: string | undefined; options: Options };
type Command = { usage: string; supports_dry_run?: true; run: (context: Context) => Promise<void> };

const OPTION_TYPES = {
    "approve": { type: "string" }, "beta": { type: "string" }, "dry-run": { type: "boolean" },
    "json": { type: "boolean" }, "public-key": { type: "string" }, "server": { type: "string" },
} as const;

function print_result<Value>({ options, print }: Context, value: Value, describe: (value: Value) => string): void {
    print(options.json ? JSON.stringify(value) : describe(value));
}

function print_list<Value>(context: Context, values: Value[], describe: (value: Value) => string): void {
    print_result(context, values, (list) => list.map(describe).join("\n") || "Nothing to show.");
}

function require_argument({ argument }: Context, description: string): string {
    if (!argument) throw new Error(`FAIL ${description} is required`);
    return argument;
}

function select_items(items: Inventory_Item[], instance_id: string | undefined): Inventory_Item[] {
    if (instance_id === undefined) return items;
    const selected = items.filter((item) => item.instance_id === instance_id);
    if (selected.length === 0) throw new Error(`FAIL no software with id ${instance_id}`);
    return selected;
}

/** A stale but unexpired catalog is still signed and usable, so being offline does not stop anything. */
async function refresh_catalog_if_possible(): Promise<void> {
    if (!load_configuration().server_url) return;
    try {
        await sync_catalog();
    } catch (error) {
        log_fail(`using the cached catalog: ${describe_error(error)}`);
    }
}

async function is_approved({ options, confirm }: Context, plan: Resolution_Plan): Promise<boolean> {
    if (options.approve === undefined) return confirm(`${describe_plan(plan)}\nProceed?`);
    if (options.approve !== plan.strategy!.revision_id) throw new Error("FAIL the proposal changed since it was approved; look at the plan again");
    return true;
}

async function execute_approved_plans(context: Context, plans: Resolution_Plan[]): Promise<Attempt_Record[]> {
    const attempts: Attempt_Record[] = [];
    for (const plan of plans) {
        if (await is_approved(context, plan)) attempts.push(execute_strategy(plan.item, plan.strategy!, plan.strategy!.revision_id));
    }
    return attempts;
}

async function run_resolve(context: Context): Promise<void> {
    if (context.options.approve !== undefined) require_argument(context, "with --approve, an instance id");
    await refresh_catalog_if_possible();
    const plans = make_plans(select_items(scan_inventory(), context.argument));
    const executable = plans.filter(({ strategy, blockers }) => strategy !== null && strategy.operations.length > 0 && blockers.length === 0);
    if (!context.options.json) plans.filter((plan) => !executable.includes(plan)).forEach((plan) => context.print(describe_plan(plan)));
    if (modes.dry_run) {
        print_list(context, executable, describe_plan);
        return;
    }
    const attempts = await execute_approved_plans(context, executable);
    await report_attempts();
    print_list(context, attempts, describe_attempt);
}

async function run_overview(context: Context): Promise<void> {
    await refresh_catalog_if_possible();
    print_result(context, make_overview(), describe_overview);
}

async function run_plan(context: Context): Promise<void> {
    await refresh_catalog_if_possible();
    print_list(context, make_plans(select_items(scan_inventory(), context.argument)), describe_plan);
}

async function run_discover(context: Context): Promise<void> {
    const [item] = select_items(scan_inventory(), require_argument(context, "an instance id"));
    const obstacle = find_discovery_obstacle(item!);
    if (obstacle) throw new Error(`FAIL Claude Code cannot help with ${item!.name}: ${obstacle}`);
    if (load_configuration().server_url) await reserve_discovery(item!);
    log_ok(`asking Claude Code about ${item!.name}; this uses your own account and can take several minutes`);
    discover_strategy(item!);
    print_list(context, make_plans([item!]), describe_plan);
}

async function run_configure({ options }: Context): Promise<void> {
    save_configuration({
        ...(options.server === undefined ? {} : { server_url: options.server }),
        ...(options["public-key"] === undefined ? {} : { public_key_pem: readFileSync(options["public-key"], "utf8") }),
        ...(options.beta === undefined ? {} : { allow_beta: parse_switch(options.beta) }),
    });
    log_ok("saved the configuration");
}

function parse_switch(text: string): boolean {
    if (text !== "on" && text !== "off") throw new Error("FAIL --beta must be on or off");
    return text === "on";
}

const COMMANDS: Record<string, Command> = {
    account: { usage: "account                        show whether you are signed in, and your standing as a contributor", run: async (context) => print_result(context, await fetch_account(), describe_account) },
    attempts: { usage: "attempts                       show past migrations", run: async (context) => print_list(context, list_attempts(), describe_attempt) },
    configure: { usage: "configure --server URL --public-key FILE --beta on|off", run: run_configure },
    contribute: { usage: "contribute ATTEMPT_ID          offer a verified strategy to everyone", run: async (context) => void (await contribute_attempt(require_argument(context, "an attempt id"))) },
    discover: { usage: "discover INSTANCE_ID           ask your own Claude Code for a strategy", run: run_discover },
    inventory: { usage: "inventory                      list applications, tools, formulae, plug-ins and services", run: async (context) => print_list(context, scan_inventory(), describe_item) },
    overview: { usage: "overview                       everything the app shows", run: run_overview },
    plan: { usage: "plan [INSTANCE_ID]             show proposals without changing anything", run: run_plan },
    quarantine: { usage: "quarantine                     list quarantined software and verify that it is inactive", run: async (context) => print_list(context, check_quarantine(), describe_quarantine) },
    resolve: { usage: "resolve [INSTANCE_ID] [--approve REVISION_ID] [--dry-run]", supports_dry_run: true, run: run_resolve },
    restore: { usage: "restore ENTRY_ID               put quarantined software back", run: async (context) => void with_exclusive_lock(() => restore_quarantine_entry(require_argument(context, "a quarantine entry id"))) },
    sign_in: { usage: "sign_in                        optional: get credit for contributions under your GitHub name", run: async ({ print }) => log_ok(`signed in as ${await sign_in(print)}`) },
    sign_out: { usage: "sign_out                       make this Mac anonymous again", run: async () => { await sign_out(); log_ok("signed out"); } },
    sync: { usage: "sync                           refresh the catalog and send queued reports", run: async () => { await sync_catalog(); await report_attempts(); } },
    update: { usage: "update                         download a newer signed version", run: async (context) => context.print((await download_update()) ?? "Up to date.") },
};

function make_usage(): string {
    return ["Usage: unrosetta COMMAND [--json]", ...Object.values(COMMANDS).map(({ usage }) => `    ${usage}`)].join("\n");
}

/** Returns the exit code: 0 for done, 1 for help, 2 for an error. */
export async function run_cli(argv: string[], terminal: Console): Promise<number> {
    try {
        const { values, positionals } = parseArgs({ args: argv, options: OPTION_TYPES, allowPositionals: true });
        const [name, argument] = positionals;
        if (name === undefined) {
            terminal.print(make_usage());
            return 1;
        }
        if (!Object.hasOwn(COMMANDS, name) || positionals.length > 2) throw new Error(`FAIL unknown command: ${positionals.join(" ")}`);
        modes.dry_run = values["dry-run"] ?? false;
        if (modes.dry_run && !COMMANDS[name]!.supports_dry_run) throw new Error(`FAIL ${name} has no dry run`);
        await COMMANDS[name]!.run({ ...terminal, argument, options: values });
        return 0;
    } catch (error) {
        log_fail(describe_error(error));
        return 2;
    }
}
