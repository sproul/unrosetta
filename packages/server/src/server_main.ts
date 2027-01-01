import { log_ok } from "@unrosetta/core";
import { create_app } from "./app.ts";
import { connect_database } from "./database.ts";
import { make_github } from "./github.ts";
import { read_secret } from "./secrets.ts";

const port = Number(process.env.PORT ?? 3000);
const database = connect_database(read_secret("database_url"));
const app = create_app(database, make_github(read_secret("github_client_id")), { writes_per_minute: 60, registrations_per_hour: 5, trusted_proxy_hops: Number(process.env.TRUSTED_PROXY_HOPS ?? 0) });
const listener = app.listen(port, "127.0.0.1", () => log_ok(`server listening on port ${port}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => listener.close(() => void database.close()));
