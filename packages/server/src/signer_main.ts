/** Run as its own system user: this is the only process that may read the signing key. */
import { connect_database } from "./database.ts";
import { run_periodically } from "./periodic.ts";
import { read_secret } from "./secrets.ts";
import { sign_approved_revisions, sign_catalog_if_changed } from "./signer.ts";

const database = connect_database(read_secret("database_url"));
const private_key_pem = read_secret("signing_key.pem");

await run_periodically("signer", 300_000, async () => {
    await sign_approved_revisions(database, private_key_pem);
    await sign_catalog_if_changed(database, private_key_pem);
});
await database.close();
