# Releasing

1. In `CHANGELOG.md`, change the heading `## <version> (unreleased)` to `## <version> (<date>)`, and merge that into `main`.
2. On GitHub: Releases > Draft a new release > tag `v<version>` on `main` > Publish. Leave the notes empty to take them from `CHANGELOG.md`.
3. `.github/workflows/release.yml` builds, tests and packages the tag's version (package.json is not edited), attaches the .vsix to the release and publishes it to the stores it can reach. The run's summary says which stores got it.

**Pre-releases:** an odd minor (0.1.x, 0.3.x, …) is always published as a pre-release; so is a release marked "Set as a pre-release". To publish an existing release again (for example after adding a store token), run the workflow by hand with its tag and the `prerelease` input.

## Store access

A store is skipped, with a line in the summary, while the workflow has no way to publish to it:

| Store | Token (repository secret) | Or trusted publishing (repository variable) |
| --- | --- | --- |
| VS Marketplace | `VSCE_PAT` | `VSCE_TRUSTED_PUBLISHING` = `true`, with a policy on the publisher page naming this repository, `release.yml` and the environment `release` |
| Open VSX | `OVSX_PAT` | `OVSX_TRUSTED_PUBLISHING` = `true`, with this workflow registered at open-vsx.org under Settings > Trusted publishers |

A token wins over trusted publishing. The `release` environment is created on the first run.

## Placeholders to fill before the first release

Values not decided yet are left as visible placeholders. `npm run check:placeholders` lists those that are left, CI shows them in its summary, and the release workflow refuses to run while one is left. A dry-run package (`npm run package`, CI) may carry them.

| Where | Placeholder | What goes there |
| --- | --- | --- |
| `package.json` `name` | `csharp-language-server` (working name) | The extension id's name part. Changing it changes the id other extensions depend on (`<publisher>.<name>`); the code's own copies of the id must change with it (`EXTENSION_ID` in `api/index.ts`, which dependents copy, and the others `npm run check:placeholders` lists). If the working name is kept, remove its line from `scripts/check-placeholders.mjs`. |
| `package.json` `publisher` | `placeholder` | The Marketplace / Open VSX publisher id. vsce accepts only a valid id here, so the stand-in is the word `placeholder`; the same id appears in the code wherever the full extension id is spelled out. |
| `package.json` `displayName`, `README.md` title | `<display name>` | The name shown in the stores and the Extensions view. |
| `package.json` `description` | starts with `DRAFT` | One sentence for the stores. |
| `resources/icon.png`, `package.json` `icon` | `resources/icon.PLACEHOLDER.txt` | A 128x128 PNG; then `"icon": "resources/icon.png"` in package.json and the placeholder file deleted. |
| `LICENSE` | `<copyright holder of the additions in this repository>` | The name on the copyright line for the additions (jomblebee's line stays). |
| `README.md` | `<marketplace link>`, `<open vsx link>` | The store pages, once the extension is published (for the first release: the links it will have). |

A new placeholder is written as angle brackets around two or more words (`<like this>`) in a shipped file, and added to this table.

## SharpDbg

The extension downloads SharpDbg from the release `sharpdbg-<version>` of this repository
(`src/debug/sharpDbgPackage.ts`). A new `SHARPDBG_VERSION` needs that release before the extension
release that pins it:

1. Build it with Microsoft's .NET SDK 11.0.101 (`npx tsx scripts/build-sharpdbg.ts`) and put the
   printed SHA-512 and size into `src/debug/sharpDbgPins.ts`; merge that into `main`.
2. Actions > SharpDbg > Run workflow on `main`, with `publish` ticked. It builds the archive again,
   fails unless it has exactly the pinned bytes, and creates the pre-release `sharpdbg-<version>`
   with it. An existing release is never replaced.
3. `npx tsx scripts/update-download-pins.ts --sharpdbg-only` checks the published asset against
   GitHub's digest and writes the same pin again (no change expected).

Until step 2, the `own` e2e scenario's SharpDbg steps need `CSLS_SHARPDBG_ARCHIVE` (AGENTS.md), and
`auto` falls back to netcoredbg for users (the download fails).

