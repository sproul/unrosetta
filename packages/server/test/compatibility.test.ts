/** The real client against the real server, from discovery to another user's migration. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { make_sandbox, OK_RESULT } from "../../client/test/sandbox.ts";
import { load_strategy, find_scanned_item } from "../../client/test/strategies.ts";
import { load_trusted_catalog } from "../../client/src/catalog_cache.ts";
import { save_configuration } from "../../client/src/configuration.ts";
import { list_attempts, save_attempt } from "../../client/src/attempt_log.ts";
import { execute_strategy } from "../../client/src/engine.ts";
import { plan_resolution } from "../../client/src/resolver.ts";
import { contribute_attempt, report_attempts, reserve_discovery, sync_catalog } from "../../client/src/server_client.ts";
import { aggregate_new_events } from "../src/aggregation.ts";
import { review_pending_revisions } from "../src/review.ts";
import { sign_approved_revisions, sign_catalog_if_changed } from "../src/signer.ts";
import { make_review_services, start_test_server, type Test_Server } from "./harness.ts";

function make_mac_with_old_meld(server: Test_Server): void {
    const sandbox = make_sandbox();
    sandbox.write_app("Applications/Meld.app", { bundle_id: "org.gnome.meld", version: "3.21.0.osx3", architectures: ["x86_64"] });
    sandbox.write("native/bin/brew", "");
    sandbox.on_command((_file, args) => {
        if (!args.includes("install")) return undefined;
        sandbox.write_app("Applications/Meld.app", { bundle_id: "org.gnome.meld", version: "3.22.3", architectures: ["arm64"] });
        return OK_RESULT;
    });
    save_configuration({ server_url: server.url, public_key_pem: server.keys.public_key_pem });
}

test("contribute on one Mac, review, sign, then resolve on another", async (context) => {
    const server = await start_test_server();
    context.after(() => server.close());
    make_mac_with_old_meld(server);
    const item = find_scanned_item("bundle:org.gnome.meld");
    const strategy = load_strategy("meld");
    await reserve_discovery(item);
    const attempt = execute_strategy(item, strategy, strategy.revision_id);
    await report_attempts();
    await report_attempts();
    assert.deepEqual(list_attempts().map((record) => [record.start_report, record.completion_report]), [["accepted", "accepted"]]);
    await contribute_attempt(attempt.start.attempt_id);

    await review_pending_revisions(server.database, make_review_services());
    await sign_approved_revisions(server.database, server.keys.private_key_pem);
    await aggregate_new_events(server.database);
    await sign_catalog_if_changed(server.database, server.keys.private_key_pem);

    make_mac_with_old_meld(server);
    await sync_catalog();
    const plan = plan_resolution(find_scanned_item("bundle:org.gnome.meld"), load_trusted_catalog());
    assert.equal(plan.strategy!.revision_id, strategy.revision_id);
    assert.deepEqual(plan.blockers, []);
    assert.equal(plan.stats!.independent_successes, 1);
    assert.equal(execute_strategy(plan.item, plan.strategy!, plan.strategy!.revision_id).completion!.outcome, "success");
    await server.close();
    await report_attempts();
    assert.equal(list_attempts()[0]!.completion_report, "unsent", "offline reports stay queued");
});

test("reporting an attempt that finishes meanwhile keeps its completion", async (context) => {
    const server = await start_test_server();
    context.after(() => server.close());
    make_mac_with_old_meld(server);
    const strategy = load_strategy("meld");
    const finished = execute_strategy(find_scanned_item("bundle:org.gnome.meld"), strategy, strategy.revision_id);
    save_attempt({ ...finished, completion: null });
    const reporting = report_attempts();
    save_attempt(finished);
    await reporting;
    assert.equal(list_attempts()[0]!.completion!.outcome, "success");
    assert.equal(list_attempts()[0]!.start_report, "accepted");
});
