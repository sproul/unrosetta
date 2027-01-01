# Architecture

    Mac                                              Linux server
    SwiftUI app -> unrosetta CLI                     Express (API, catalog, downloads)
                    scanner (read-only)                   |
                    resolver <- signed catalog ---- PostgreSQL ---- worker (review, statistics, maturity)
                    engine -> quarantine, brew            |
                    Claude Code (web tools only)       signer (only holder of the private key)

## A migration

1. The scanner reads Mach-O headers, property lists and Homebrew's records directly. It needs no privileges and starts no Intel code.
2. The resolver filters the cached catalog by applicability, ranks it, and reports what blocks each plan.
3. The user approves one revision. The engine repeats every check, then runs the operations.
4. Postconditions are checked on disk. If any fails, the replacement is set aside and the original is restored.
5. The attempt is journaled locally from the start, and reported when a server is configured and reachable.

## Decisions

| Decision | Why |
|---|---|
| TypeScript run directly by Node 24, no build step | One language and one policy implementation for client and server; few dependencies |
| The app only runs the CLI and shows its JSON | One implementation of everything that matters |
| PostgreSQL in production, PGlite in tests | Tests use real PostgreSQL semantics without a service |
| Revision id is a content hash | Immutability can be checked by anyone; local and published attempts join naturally |
| The catalog is one signed manifest | Entries, maturity and revocations cannot be mixed from different times; a sequence number stops replay and a seven-day expiry stops freezing |
| Quarantine renames into a folder with no permissions | Atomic, keeps all metadata, and blocks both Finder and shells |
| Manifest entry is written before the move | Every crash point can be recovered |
| Attempt journal doubles as the outbox | Nothing to keep in sync |
| Events are append-only, counters derived | Statistics can be rebuilt at any time |
| Event appends are serialized until commit | Otherwise the aggregator could skip an event that commits late |
| One vote per installation for maturity | A single busy or hostile installation cannot promote or demote |
| An expired catalog offers nothing, but its revocations still apply | Fails closed without locking the user out of their quarantine |
| A crash-safe step compares inodes | The original is recognized after a rename, whatever its path |
| A kernel file lock guards all changes | It disappears with the process, so there are no stale locks to guess about |
| Sign-in is optional and through GitHub only | Scanning, migrating and contributing stay anonymous; no passwords to protect |
| The server, not the client, talks to GitHub | A token obtained by another app cannot be used to impersonate somebody; the client never holds one |
| A contributor is proven when a strategy works for another person | A second Mac of the same GitHub user does not count, even after signing out. A Mac that never signed in cannot be recognized as theirs, so "proven" is evidence, not proof |
| Signer is a separate process that repeats all checks | Compromise of the web server or the reviewer does not yield a signature |

## Local state

`~/Library/Application Support/Unrosetta`: `manifest` (quarantine entries), `quarantine` (software), `attempts` (journal and settings backups), `strategies` (local discoveries), `catalog.json`, `configuration.json`, `installations` (one anonymous identity per server). All private to the user.
