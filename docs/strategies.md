# Strategies

The authoritative format is `packages/core/schema/strategy.schema.json`; `packages/core/src/policy.ts` adds the rules a schema cannot express. Examples are in `fixtures/strategies`. They are test fixtures based on observations, not verified claims about current packages.

A strategy names a product, a version expression, a category, where the native software comes from, an ordered list of trusted operations, and the postconditions that must hold. It cannot contain commands, paths outside known settings folders, or package-manager arguments.

`revision_id` is the SHA-256 of the canonical content. Any change makes a new revision, which starts over in Beta. It also means a local attempt and the revision published from it later have the same id, so nothing needs to be linked or can be counted twice.

## Operations

| Operation | Effect |
|---|---|
| `backup_settings` | Copies the `preserve` paths into the attempt's private folder |
| `quarantine_source` | Moves the Intel software to quarantine and deactivates references to it |
| `install` | Installs one declared source: a Homebrew cask or formula, or a zip from GitHub with a checksum and signing team |

The source is always quarantined before anything is installed, so an installer can never overwrite the original.

## Version expressions

| Form | Matches |
|---|---|
| `*` | every known version |
| `2.*`, `3.1.*` | versions with that prefix; `2.*` matches `2`, `2.0` and `2.9-beta1`, not `20.1` |
| `3.1.4` | that version; missing components count as zero, so `3.1` equals `3.1.0` |
| `>=2.0 <3.0` | all comparators must hold; `>=`, `>`, `<=`, `<` |

- An unknown version matches nothing, not even `*`.
- Prereleases (`dev`, `alpha`, `beta`, `pre`, `rc`) sort before their release. `<3.0` also excludes `3.0-beta1`.
- `1.24.5_1` is a Homebrew revision and sorts just after `1.24.5`. `+build` metadata is ignored.
- Other suffixes, such as `3.21.0.osx3` or `1.1.1w`, have no defined order. They match exactly, by prefix, and in ranges whose bounds differ in the numeric part.
- Versions that start with a year from 1990 to 2099, `2024-06-30` and `20240630` are dates. Dates and ordinary versions are never ordered against each other, so a range over one never matches the other.
- Anything else, such as `HEAD-abc123`, matches only itself and `*`.

A match never authorizes execution. That takes approved security state, policy, preconditions and the user's approval of that exact revision.

## Ranking

In order: category (existing native copy, then native upgrade, package replacement, and substitution last), GA before Beta, version specificity, fewer installation methods, no administrator rights, the lower bound of the 95% confidence interval of the success rate by independent installations, and recency.
