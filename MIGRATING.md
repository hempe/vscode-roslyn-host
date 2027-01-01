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

Copy [src/api.ts](src/api.ts) into your repository (types only; it imports nothing at run time).
Keep one small module that talks to it, so the rest of your code does not change:

```ts
const extension = vscode.extensions.getExtension<CSharpLanguageServerApi>("placeholder.csharp-language-server");
const api = await extension!.activate();
if (api.apiVersion !== 1) { /* tell the user to update */ }
```

## 3. Tell it what to load

| Your state | Call |
| --- | --- |
| One solution is active | `api.openSolution(file)` |
| Several solutions, none chosen yet | `api.awaitSolutionChoice(candidates)` |
| Loose projects | `api.openProjects(files)` |
| No solution | nothing: the server finds the projects (through `findFiles`, below) |
| Build configuration (Debug, Release) | `api.setBuildConfiguration(name)` at start and on each change |

Call them again on every change. They reject when the user's `loadMode` setting never loads what
you asked for; log that and go on.

## 4. Plug in what you do better

`api.registerHost({...})`, every hook optional:

- `findFiles(globs)`: your project discovery, with your excludes.
- `restore(project, { force })`: your restore, so it shows in your UI.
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
  attributes appear in `launch.json` IntelliSense.
- Debug adapter trackers and `onDidTerminateDebugSession` checks use `api.debugType`.
- Old `launch.json` files with your former type keep working with a resolve-only provider:

  ```ts
  vscode.debug.registerDebugConfigurationProvider("your-old-type", {
    resolveDebugConfiguration: (_folder, config) => ({ ...config, type: api.debugType }),
  });
  ```

- `api.acquireDebugger()` downloads netcoredbg ahead of the first session (for example while your
  build runs); `api.debuggerStatus` says where it is.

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
- your download pins for Roslyn and netcoredbg, and their notices;
- runtime dependencies only the server used (`vscode-languageclient`, an unzip library).

Keep your C# grammar and snippets if you have them.

## 8. Your users' settings

This extension's settings have their own names: `csharpLanguageServer.server.*` and
`csharpLanguageServer.debug.{version,debuggerPath,logging}`. Copy the old values once:

- `inspect()` each old key, write the value to the new key in the same scope (user, workspace)
  where the new one is not set yet;
- remember that you did (`globalState` for user settings, `workspaceState` for the workspace);
- where a user set `editor.defaultFormatter` to your extension for `[csharp]` or
  `[aspnetcorerazor]`, set it to this one;
- the old entries cannot be removed (VS Code does not write settings no extension declares); say so
  in your changelog.

## 9. Tests

- Test runs that start VS Code with `--disable-extensions` also disable an installed dependency.
  Load this extension as a second development extension instead:
  `extensionDevelopmentPath: [yourRoot, hostFolder]`, where `hostFolder` is its unpacked `.vsix`
  (`extension/` inside) or a checkout built with `npm run build`.
- Read the server's state through `api.status`, not through commands of your own.
- Its commands (`csharpLanguageServer.restart`, `.start`, `.stop`) and settings replace yours in
  tests.

## What it does not do yet

Places where your extension still has to do it itself, or take care:

- There is no call to go back to "no solution" once you opened one.
- The server starts when this extension activates, before your first `openSolution`; a fast start
  can load the projects once before your solution arrives.
- Some defaults differ from what a bundled server had (`diagnosticsScope` is `openFiles` here);
  keep yours with `configurationDefaults` in your manifest.
- Its launch attributes mark `program` as required, which `launch.json` IntelliSense may also ask of
  your own configurations.
- Its debugger log is an output channel named "C# Debugger"; if yours has the same name, users see
  two.
