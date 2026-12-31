# Deployment

Any Linux server with Node 24, PostgreSQL 15 or later, and a reverse proxy for TLS. The processes listen on localhost only.

## Set up

    sudo -u postgres createuser unrosetta --pwprompt
    sudo -u postgres createdb unrosetta --owner unrosetta
    git clone REPOSITORY /opt/unrosetta && cd /opt/unrosetta && npm ci --omit=dev

Secrets are files with mode 600 in `~/.unrosetta-server` of the system user that runs the process:

| File | Needed by |
|---|---|
| `database_url` | server, worker, signer, admin |
| `anthropic_api_key` | worker |
| `signing_key.pem` | signer, and admin when publishing a release |

Run the server, worker and signer as three system users, so that only the signer can read the key. Then:

    npm run admin -- migrate
    npm run admin -- generate_signing_key     # as the signer user; back the file up offline

Copy `deploy/unrosetta@.service` to `/etc/systemd/system`, then enable `unrosetta@server`, `unrosetta@worker` and `unrosetta@signer`. Point the proxy at port 3000 and set `TRUSTED_PROXY_HOPS=1`, or rate limits will treat all clients as one.

`publish_release` also runs as the signer user, which needs write access to `packages/server/releases`.

Connect a client:

    unrosetta configure --server https://unrosetta.example.org --public-key public_key.pem
    unrosetta sync

## Operate

    npm run admin -- revoke REVISION_ID "reason"          # clients see it at their next sync
    npm run admin -- quarantine REVISION_ID "reason"
    npm run admin -- add_alias "Friendly Windows" bundle:com.example.app
    npm run admin -- publish_release Unrosetta.zip 0.2.0
    npm run admin -- rebuild_statistics

Back up PostgreSQL daily. `attempt_events` cannot be recreated; the counters can. Promotion criteria are in `packages/server/config/maturity.json`.

## Local development

Tests need no services. To run the server locally, put a PostgreSQL URL in `~/.unrosetta-server/database_url`, then `npm run admin -- migrate` and `npm run server`. Clients accept `http://127.0.0.1`.

## Estimated monthly cost

| Item | Basis | Cost |
|---|---|---|
| Small virtual server with PostgreSQL | 2 vCPU, 4 GB | about $10 to $25 |
| AI review | about 3,000 input and 2,000 output tokens, at $4 and $20 per million | about $0.05 per submission |
| Discovery | runs on the contributor's own Claude account, capped at $2 per discovery | $0 |

These are estimates, not measurements. AI calls, including failed ones, are capped at 300 a day, so its worst case is about $16 a day. Each installation can submit 10 strategies a day.
