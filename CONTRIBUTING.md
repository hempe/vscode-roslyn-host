# Contributing

## Build and test

Needs Node.js (the version in `.nvmrc`) and, to run the language server, a .NET SDK.

```bash
npm ci
npm run check-types   # TypeScript
npm run lint          # oxlint
npm test              # unit tests (node:test)
npm run build         # dist/extension.js
npm run package       # artifacts/<name>-<version>.vsix
npm run check:vsix    # the .vsix holds only the shipped files and stays under its size limit
```

CI runs the same on Linux, Windows and macOS for every push and pull request (`.github/workflows/ci.yml`).

## Code from C# Solution Explorer

Most of the code comes from [jomblebee's C# Solution Explorer](https://github.com/Jomblebee/csharp-solution-explorer), extracted with its history and at the same paths. So fixes can go back to him as patches:

- Keep his files and paths recognisable; don't restructure his code for taste.
- A change to one of his files is a small commit of its own, its message starting with `Fix:` or `Seam:`, and listed in `UPSTREAM-PATCHES.md`.

## Pull requests

- A test for every behaviour you add or fix.
- A change users notice gets a line in `CHANGELOG.md`, under the version at the top.
- New shipped dependencies: run `npm run notices` and commit `THIRD_PARTY_NOTICES.md`; CI checks that it is current and that every licence is permissive.
- A new kind of file in the package: add it to `.vscodeignore` and to `scripts/check-vsix.mjs`.

Releasing: see [RELEASING.md](RELEASING.md).
