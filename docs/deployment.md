# Deployment

The server runs on Ubuntu or Debian with systemd, or for testing on an Apple Silicon Mac, behind a reverse proxy for https. It listens on localhost only.

## Deploy

As a normal user, who on Linux may use sudo:

    git clone https://github.com/sproul/unrosetta.git && bash unrosetta/util/deploy.sh

Run the same script again to deploy a new version. It pulls, installs what is missing (PostgreSQL, the Node version in `.tool-versions`), installs the new commit in its own directory, creates the database and signing key once, applies migrations, switches the three services to the new version and checks that they keep running. They also start at boot. Uncommitted changes are not deployed.

If it fails before the switch, the site keeps running as it was. To go back to an earlier version, check out that commit and run `bash util/deploy.sh --no-pull`; migrations are not undone.

The first time, it stops with a `WARN` (exit code 3) before installing anything, because two values have to come from you: an Anthropic API key and a GitHub OAuth client ID. It prints the steps for each. The comments at the top of the script explain how to reuse this in another project.

The script does not set up https. Point a reverse proxy at port 3000 on the same machine; exactly one proxy is expected (`TRUSTED_PROXY_HOPS` in `util/unrosetta@.service.template`), or rate limits will treat all clients as one.

| | Linux | Mac |
|---|---|---|
| Installed in | `/opt/unrosetta` | `/opt/homebrew/var/unrosetta` |
| PostgreSQL | apt | Homebrew |
| Services | systemd, a separate user for each | launchd, as you, while you are logged in |
| Logs | `journalctl -u unrosetta@server` | `~/Library/Logs/unrosetta` |

On a Mac nothing keeps the web server away from the signing key, so do not run a public site there.

To remove it from a Mac: `launchctl bootout gui/$UID/unrosetta.server` (also `signer` and `worker`), then delete `~/Library/LaunchAgents/unrosetta.*.plist`.

## Secrets

Everything is in `~/.unrosetta-server` of the user who deploys, as files with mode 600. On Linux, systemd hands each process a private copy of only what it needs:

| File | Comes from | Given to |
|---|---|---|
| `anthropic_api_key` | you | worker |
| `database_url` | the script | server, signer, worker |
| `github_client_id` | you; it is public, not a secret | server |
| `signing_key.pem` | the script; back it up offline | signer |

The user who deploys can read all of them, so protect that account.

Connect a client:

    unrosetta configure --server https://unrosetta.example.org --public-key public_key.pem
    unrosetta sync

## Operate

On a Linux server, first run `cd /opt/unrosetta/current` and `export PATH=/opt/node-vVERSION/bin:$PATH`.

    npm run admin -- revoke REVISION_ID "reason"          # clients see it at their next sync
    npm run admin -- quarantine REVISION_ID "reason"
    npm run admin -- add_alias "Friendly Windows" bundle:com.example.app
    npm run admin -- publish_release Unrosetta.zip 0.2.0
    npm run admin -- rebuild_statistics

Back up PostgreSQL daily. `attempt_events` cannot be recreated; the counters can. Promotion criteria are in `packages/server/config/maturity.json`.

## Local development

Tests need no services. To run the server locally, put a PostgreSQL URL in `~/.unrosetta-server/database_url` and a client ID in `github_client_id`, then `npm run admin -- migrate` and `npm run server`. Clients accept `http://127.0.0.1`.

## Estimated monthly cost

| Item | Basis | Cost |
|---|---|---|
| Small virtual server with PostgreSQL | 2 vCPU, 4 GB | about $10 to $25 |
| AI review | about 3,000 input and 2,000 output tokens, at $4 and $20 per million | about $0.05 per submission |
| Discovery | runs on the contributor's own Claude account, capped at $2 per discovery | $0 |

These are estimates, not measurements. AI calls, including failed ones, are capped at 300 a day, so its worst case is about $16 a day. Each installation can submit 10 strategies a day.
