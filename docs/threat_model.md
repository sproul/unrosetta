# Threat model

Protected: the user's software, settings and privacy; the signing key; the integrity of the catalog and its statistics.

| Threat | Defense | What remains |
|---|---|---|
| Contributor submits a harmful strategy | Closed set of operations; approved sources only; policy on client, server and signer; independent AI review; Beta state; user approval | A trusted source can itself be compromised. Homebrew and GitHub are trusted. |
| Substitution presented as an upgrade | Policy requires upgrades and redundant copies to end with the same product; every other destination needs extra authorization | Product ids are chosen by app developers and can be imitated |
| Prompt injection against the reviewer | Policy runs first and cannot be overridden; text screening; reviewer has no tools; a structured verdict that can only refuse | Screening is heuristic |
| Prompt injection against discovery | Claude Code gets only web search and fetch, no files, shell, settings or MCP; the output is checked by policy | A misled model can propose a poor but permitted strategy |
| Web server compromised | It has no signing key; the signer lists only revisions that carry its own signature; clients verify the signature, sequence and expiry | It can deny service, read anonymous reports, falsify statistics and hide revocations |
| Database altered | The signer re-verifies content hashes, policy and review records | Someone who can forge review records can get policy-compliant content signed |
| Signing key stolen | Separate process and user; operator-only access | Clients pin one key; rotation needs a client release |
| Old catalog replayed | Highest accepted sequence is stored apart from the cache; seven-day expiry | Up to seven days without a revocation if the network is blocked |
| Fake telemetry | Random tokens, rate limits, one vote per installation | Many fake installations are possible, so independence is never proven |
| Installer runs hostile code | Homebrew checksums; signing team and Gatekeeper checks for zips | Installers run with the user's rights |
| Failure in the middle of a migration | Journal, atomic rename, recovery on the next change, exclusive lock | A disk failure can still lose data |
| Sign-in phishing: somebody is talked into entering another person's code | No permissions are requested, and the account only carries credit | Contributions could be credited to the wrong person |
| Private data leaks | Only schema-defined fields are sent; paths, emails and credentials are screened; no logs | Product names reveal what is installed. Signing in links them to a GitHub user on the server; signing out removes the link |

AI approval, signatures, GA status and success rates lower the risk. None of them guarantees that a strategy is safe.

Server-side *strategy quarantine* withdraws a strategy from the catalog. *Local quarantine* deactivates software on one Mac. They are unrelated.
