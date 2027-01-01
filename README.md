# Unrosetta

Finds software on an Apple Silicon Mac that still needs Rosetta, and moves you off it without deleting anything.

- `packages/core`: strategy and attempt schemas, version matching, security policy, ranking, signing. Shared by client and server.
- `packages/client`: the `unrosetta` command: scanner, resolver, execution engine, quarantine, Claude Code discovery.
- `packages/server`: Express API and browser catalog, review and aggregation worker, signer.
- `macos`: SwiftUI app over the command line client.

## Try it

Needs Node 24 (an arm64 build, or Unrosetta itself runs under Rosetta).

    npm install
    npm run check                         # typecheck and all tests
    npm run unrosetta -- inventory        # read-only
    npm run unrosetta -- plan             # read-only
    npm run unrosetta -- resolve          # asks before each migration
    npm run unrosetta -- quarantine
    npm run unrosetta -- restore ENTRY_ID
    macos/build_app.sh                    # builds macos/dist/Unrosetta.app

Without a server, `unrosetta discover INSTANCE_ID` asks your own Claude Code for a strategy, and `resolve` can then use it.
To get credit for strategies you contribute, run `unrosetta sign_in`. It is optional.
Add `--json` for machine-readable output, and `--dry-run` to `resolve` to change nothing.

## Run the server

    bash util/deploy.sh      # on Ubuntu, Debian or a Mac; installs, deploys and starts everything

## Documentation

- [Architecture and decisions](docs/architecture.md)
- [Strategies and version expressions](docs/strategies.md)
- [Threat model](docs/threat_model.md)
- [Deployment and costs](docs/deployment.md)
- [Limitations and what is not built yet](docs/limitations.md)
