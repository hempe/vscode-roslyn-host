# Moving to this extension from a bundled server

For an extension that downloads and runs its own Roslyn server or netcoredbg, and wants to use this
one instead. With it, only one server runs, whoever else depends on it.

The worked example is jomblebee's C# Solution Explorer: its switch deleted about 10,800 lines (the
server, the debug adapter, their tests) and changed about 900, most of them in tests and docs.

## 1. Depend on it

In your `package.json`:

```json
"extensionDependencies": ["placeholder.csharp-language-server"]
```

VS Code installs it with yours and activates it before yours.

While your extension still bundled a server, this one stayed off when it saw yours. A version of
yours that lists this one in `extensionDependencies` is not a conflict.

## 2. Get the API

The API's types are in [api/index.ts](api/index.ts): one file that imports nothing at run time
(only `vscode`'s types). Either:

- copy it into your repository, or
- install the package in [api/](api/) (`csharp-language-server-api`; not on npm yet) and let your
  bundler take its two constants in.

It also holds the extension id and the API version, so the id is in one place in your code:

```ts
import { API_VERSION, EXTENSION_ID, type CSharpLanguageServerApi } from "./csharpLanguageServerApi";

const extension = vscode.extensions.getExtension<CSharpLanguageServerApi>(EXTENSION_ID);
const api = await extension!.activate();
if (api.apiVersion !== API_VERSION) { /* tell the user to update one of the two */ }
```

Your `package.json` still names the id in `extensionDependencies` (a manifest cannot import it).
When the extension gets its real id, those two places change.

Keep one small module that talks to the API, so the rest of your code does not change.

## 3. Tell it what to load

| Your state | Call |
| --- | --- |
| One solution is active | `api.openSolution(file)` |
| A solution filter (.slnf) is active, or you leave projects out (unloaded) | `api.openSolution(filter)`: the server loads the projects the filter lists |
| Several solutions, none chosen yet | `api.awaitSolutionChoice(candidates)` |
| Loose projects | `api.openProjects(files)` |
| No solution (at start) | `api.closeSolution()`: the server finds the projects (through `findFiles`, below) |
| The solution went away (closed, deleted) | `api.closeSolution()` |
| Build configuration (Debug, Release) | `api.setBuildConfiguration(name)` at start and on each change |

Call them again on every change. They reject when the user's `loadMode` setting never loads what
you asked for; log that and go on.

A project you leave out stays out: opening one of its files does not load it (the server would by
itself; this extension turns that off, as Microsoft's C# extension does). Its files open as loose
files. The user's `loadProjectsOnDemand` setting turns it back on.

The server starts when this extension activates, which is before yours. So that its first load is
your choice and not the projects it finds by itself, register your host first, with
`opensWorkspace: true` (next section). The first load then waits for your first call from the table
(at most 30 seconds). Without a solution, that call is `closeSolution()`.

## 4. Plug in what you do better

`api.registerHost({...})`, every hook optional. Call it first thing in your `activate`:

- `opensWorkspace: true`: you tell the server what to load (section 3); its first load waits for you.
- `findFiles(globs)`: your project discovery, with your excludes.
- `restore(project, { force })`: your restore, so it shows in your UI. A project that was never
  restored is restored by the server itself, without this hook: `api.status.restoring` lists the
  files while it does (absolute paths), so your UI can show it or wait for it.
- `assetsFile(project)`: where `project.assets.json` is, if you know about moved `obj` folders.
- `restartDebugSession(session, config, slowStart)`: how a session that asked to restart starts
  again (your F5 flow).

Dispose the registration when you deactivate.

## 5. Debugging

- Launch and attach with `type: api.debugType` (`csharpLanguageServer.dotnet`). The adapter takes
  `program`, `args`, `cwd`, `env`, `stopAtEntry`; attach takes `processId`.
- Your configuration provider (build first, launch profiles, terminals) registers for the same type
  and resolves your own attributes (`project`, `launchProfile`, ...) into those.
- Your `debuggers` contribution can use the same `type`: VS Code merges it with this one's, so your
  attributes appear in `launch.json` IntelliSense. Without it, `launch.json` flags them ("Property
  project is not allowed").
- `program` is not required in `launch.json`, so your project-based configurations get no warning.
  Your provider fills it in; a launch that still has no `program` when it starts fails with a
  message that says so.
- Debug adapter trackers and `onDidTerminateDebugSession` checks use `api.debugType`.
- Old `launch.json` files with your former type keep working with a resolve-only provider:

  ```ts
  vscode.debug.registerDebugConfigurationProvider("your-old-type", {
    resolveDebugConfiguration: (_folder, config) => ({ ...config, type: api.debugType }),
  });
  ```

- `api.acquireDebugger()` downloads the debugger ahead of the first session (for example while your
  build runs); `api.debuggerStatus` says where it is, and `name` which one.
- Which debugger runs is the user's setting `csharpLanguageServer.debug.debugger`: SharpDbg where a
  .NET 11 runtime is installed (`auto`), else netcoredbg (README, "The debugger"). Your
  configurations stay the same for both. What you did around netcoredbg may now be done twice or not
  be needed:
  - logpoints and hit counts: SharpDbg has them, and for netcoredbg this extension adds them; drop
    your own emulation;
  - `console: integratedTerminal` works with SharpDbg (netcoredbg ignores it); your own
    external-terminal attach (`ownsExternalProcess`) keeps working with both;
  - `[DebuggerDisplay]`, `[DebuggerTypeProxy]`, `Nullable<T>` members, LINQ in Watch and Set Next
    Statement come with SharpDbg; a workaround of yours for netcoredbg's lack of them should check
    `api.debuggerStatus.name`.

## 6. Talking to the server

- `api.sendServerRequest(method, params)` and `api.sendServerNotification(method, params)`, like the
  C# extension's `experimental.sendServerRequest`.
- `api.applyCodeAction(action)` applies one of the server's nested code actions (for example
  "Suppress in source" from a "Suppress or configure issues" group).
- `api.status` and `api.onDidChangeStatus`: the phase, the loaded solution, what it is doing.

## 7. Take out of your manifest and code

This extension has all of it now:

- the server and debugger settings, commands, status view, menus and welcome views;
- the `aspnetcorerazor` language, its grammar and language configuration;
- `editor.defaultFormatter` in `configurationDefaults`, and any stand-in formatter;
- the client commands (`roslyn.client.*`, `dotnet.test.run`): registering them a second time throws;
- your download pins for Roslyn and netcoredbg (SharpDbg's are here too), and their notices;
- runtime dependencies only the server used (`vscode-languageclient`, an unzip library).

Keep your C# grammar and snippets if you have them.

## 8. Your users' settings

This extension's settings have their own names: `csharpLanguageServer.server.*` and
`csharpLanguageServer.debug.{version,debuggerPath,logging}`. Copy the old values once, at activation:

```ts
const copied = await api.copySettings([
  { from: "myExtension.languageServer.logLevel", to: "csharpLanguageServer.server.logLevel" },
  { from: "myExtension.debug.logging", to: "csharpLanguageServer.debug.logging" },
]);
for (const c of copied) output.appendLine(`Moved ${c.from} to ${c.to} (${c.scope} settings).`);
```

- It copies a value in the user's settings and in the workspace's (not per folder) where the new
  key is not set there yet.
- Each move runs once per machine (user settings) and once per workspace; this extension remembers
  it. A value the user changes or removes later is not copied back.
- It refuses a `to` that is not one of this extension's settings.
- Where a user set `editor.defaultFormatter` to your extension for `[csharp]` or
  `[aspnetcorerazor]`, set it to this one yourself (a language-specific value; `copySettings` does
  not move those).
- The old entries cannot be removed (VS Code does not write settings no extension declares); say so
  in your changelog.

## 9. Defaults that differ

What a user of your bundled server notices when nothing is set. Keep your behaviour with
`configurationDefaults` in your manifest where you want it.

| What | This extension | jomblebee's extension (0.25.1) |
| --- | --- | --- |
| `diagnosticsScope` | `openFiles` | `fullSolution` |
| Opening a file of a project that is not loaded | opens as a loose file (`loadProjectsOnDemand` unset; on in `loadMode` `openProjects`) | loads its project (the server's default) |
| `editor.defaultFormatter` for `[csharp]`, `[aspnetcorerazor]` | not claimed: VS Code picks the only C# formatter | his extension |
| `editor.formatOnType` for `[aspnetcorerazor]` | not set (VS Code's default, off) | `true` |
| `editor.tabCompletion` for `[csharp]`, `[aspnetcorerazor]` | not set | `onlySnippets` |
| `loadMode` `auto` with no host solution | every project the server finds | his active solution (his discovery) |
| Debugger output channel | "C# Language Server: Debugger" | "C# Debugger" (the server's is "C# Language Server" in both) |
| Debug type | `csharpLanguageServer.dotnet` | `csharp-netcoredbg` |

Every other server and debugger setting has the same default under its new name. His
`solutionPath` and the F5 settings (`debug.handleF5`, `f5Console`, `buildBeforeLaunch`, ...) have no
counterpart here: they stay his.

## 10. Tests

- Test runs that start VS Code with `--disable-extensions` also disable an installed dependency.
  Load this extension as a second development extension instead:
  `extensionDevelopmentPath: [yourRoot, hostFolder]`, where `hostFolder` is its unpacked `.vsix`
  (`extension/` inside) or a checkout built with `npm run build`.
- Read the server's state through `api.status`, not through commands of your own.
- Its commands (`csharpLanguageServer.restart`, `.start`, `.stop`) and settings replace yours in
  tests.

## What it does not do yet

- Settings cannot move by themselves: each dependent calls `copySettings`, and the old entries
  stay in users' `settings.json` as unknown settings.
- A dependent that registers its host after the server's first load (an activation event later than
  this extension's) gets the restart it always got: `opensWorkspace` waits only from registration on.
