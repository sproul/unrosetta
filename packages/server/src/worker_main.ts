/** Review and aggregation, apart from request handling. Run exactly one instance. */
import maturity_criteria from "../config/maturity.json" with { type: "json" };
import { aggregate_new_events } from "./aggregation.ts";
import { make_ai_reviewer } from "./ai_reviewer.ts";
import { connect_database } from "./database.ts";
import { update_maturity } from "./maturity.ts";
import { run_periodically } from "./periodic.ts";
import { review_pending_revisions } from "./review.ts";
import { read_secret } from "./secrets.ts";
import { verify_source } from "./source_verifier.ts";

const database = connect_database(read_secret("database_url"));
const review_services = { verify_source, review_with_ai: make_ai_reviewer(read_secret("anthropic_api_key")) };

await Promise.all([
    run_periodically("aggregation worker", 60_000, async () => {
        await aggregate_new_events(database);
        await update_maturity(database, maturity_criteria);
    }),
    run_periodically("review worker", 60_000, () => review_pending_revisions(database, review_services)),
]);
await database.close();
