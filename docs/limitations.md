# Limitations

Not built yet:

- **Administrator rights.** Software owned by root, such as AWS VPN Client, is detected and planned but the migration is deferred with the reason `needs_admin`.
- **Composite Homebrew migration.** Formulae are migrated one at a time and only when no other Intel formula needs them, so leaves go first. The Intel Homebrew itself is never retired. The records and statistics already distinguish parent and constituent attempts.
- **Homebrew services.** Formulae that run as a service are refused, because their data is not migrated.
- **Forcing universal apps to run natively** (`native_configuration`). The policy refuses this category.
- **Disk images and pkg files.** Direct downloads must be zip files; use a cask otherwise.
- **A distributable app.** `build_app.sh` makes an ad hoc signed app that uses the Node and the checkout on this Mac. Distribution needs a Developer ID, notarization and a bundled Node.
- **Self-update.** `unrosetta update` downloads and verifies a release but does not install it.
- **Sign-in from the app.** Use `unrosetta sign_in`, `account` and `sign_out` in a terminal.

Behavior to know about:

- Discovery is refused before it starts for software that no strategy can address: plug-ins, services, and items of unknown version.
- If native Homebrew already records a cask as installed, its strategy is blocked, because `brew install` would silently do nothing.
- Programs of other users are recognized as running only by the path they were started with.
- Dock icons and Login Items in System Settings that point to quarantined software stay visible but no longer work.
- Items of the current user's crontab are not inspected.
- The version of most standalone tools is unknown, because the scanner does not run them. Unknown versions match no strategy.
- "Compiled locally" is a guess based on a missing code signature.
- An app with Intel-only parts and native main code is listed as native, with the parts mentioned.
- Whether an application works is not tested. Verification covers architecture, version, settings and deactivation.
- Catalog search filters in memory. That is fine for thousands of strategies, not for hundreds of thousands.
- Run only one worker process.
