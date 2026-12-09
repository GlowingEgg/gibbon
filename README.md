# Gibbon

Find the preview for the worktree you’re working in, by the name of the task. Open it in your regular Chrome browser. Rename it in Chrome and the agent sees that name on its next context check.

Local only. No account, web API, port scanning, or replacement browser. The macOS helper inventories your listening processes and discovers HTTP previews in Git worktrees automatically.

## Get running

Requires macOS, Chrome, and Node **22.13+** (Node 22 LTS recommended).

```sh
npm ci
npm run build
./bin/gibbon install --dry-run
./bin/gibbon install
```

The installer writes a Chrome Native Messaging registration, two small launchers with the absolute Node path, and the same portable skill into `~/.agents/skills/gibbon` for Codex and `~/.claude/skills/gibbon` for Claude Code. It prints every path before installation, refuses to overwrite unowned/edited files, and leaves harness configuration alone. Keep this checkout at its installed location; rerun the installer if it moves. No sudo.

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and choose this project’s **dist/extension** directory.
3. Pin Gibbon to the toolbar. Click it, or use **Alt+Shift+G** (Option+Shift+G on Mac; configurable at `chrome://extensions/shortcuts`).
4. Restart agent sessions to discover the new skill. Ask the agent to start a preview as usual. Gibbon discovers servers automatically; the agent also registers the task name and its own rename inbox. Explicit `gibbon` registration remains available as a fallback.

The helper starts on demand and stays independent of Chrome and agent sessions. Once started, it discovers servers and removes missing worktree entries even with Chrome closed. Closing Chrome or a conversation doesn’t stop previews or remove a worktree that still exists.

## Full page and optional New Tab

Click **Full page ↗** in the popup for a responsive dashboard without changing New Tab. **Settings** lets the toolbar and shortcut open either the compact popup or the full page.

To use Gibbon as New Tab, additionally load **dist/extension-new-tab** as a separate unpacked extension. This optional add-on requires the main extension. Choose Compact popup for **Both**, or Full page for **New Tab only**. For **Popup only**, leave the add-on disabled or uninstalled: the main extension never claims New Tab, so your existing provider is preserved. Disable/remove the add-on through Chrome to opt out; Chrome controls provider precedence.

In the dashboard, selecting a preview opens it in that current tab. Use its overlapping-tabs button to return to an existing tracked preview with its navigation and drafts intact. Cmd/Ctrl+click or the outward arrow opens a new tab. Search does not take initial focus from Chrome's address bar.

See [New Tab decisions, setup and verification](docs/new-tab.md). This remains a source development build; neither package has been published to the store.

## Updating a local install

From this checkout:

```sh
npm run refresh
```

This rebuilds the helper and extension, refreshes the installer-owned bridge/skills, and restarts only the verified Gibbon daemon. Then click **Reload** on Gibbon at `chrome://extensions`. Restart agent sessions to load updated skills. The fixed manifest key keeps extension ID **jineejpibeopkcbemdiflagjlmgnmhjl** stable. Normal updates do not require removing the extension or clearing the registry.

For individual steps: `npm run build`, `./bin/gibbon install`, then `./bin/gibbon daemon restart`. Run `./bin/gibbon doctor --json` to compare expected/running app versions and immutable build IDs and inspect discovery diagnostics. An old in-memory helper reports a build mismatch until restarted. If the checkout moved, rerun the installer from its new location; the installer verifies ownership before replacing its launchers.

If Chrome’s unpacked extension still points at the former checkout folder after a rename, use **Load unpacked** to select the current `dist/extension` directory. Its manifest key gives it the same extension ID; keep the extension’s data and registry.

In a restricted agent session, Git metadata, home-directory installation files, sockets, or browser startup may be denied even when source edits succeed. Run the refresh command and live checks in a normal terminal when those operations are blocked.

## Automatic discovery and cleanup

Every five seconds, the running macOS helper inventories this user’s TCP listeners with `lsof`. It rotates through at most 24 listener endpoints per scan with four concurrent checks. It requires an accessible Git worktree, matching listener PID/start identity and exact Git-worktree ownership, and an HTTP(S) response before registering. It does not probe arbitrary ports or infer a conversation identity. Discovery can take longer with many listeners; unsupported ownership inspection, inaccessible cwd, or untrusted local TLS certificates require explicit registration.

Discovered entries have a branch/worktree name until an agent or user supplies a better one. Explicit service registration adopts the matching automatic entry and keeps manual service metadata authoritative. Failed listener inventories preserve entries. Successful inventories remove automatically discovered services whose listeners disappeared, and empty discovery-only environments disappear as well; manually registered services remain available for diagnosis.

Deleted or recreated worktree identities are removed from registry metadata, including their bindings, services, notices, deliveries, and cached mutation replies. Filesystem permission/I/O failures preserve entries. Cleanup never deletes source files, removes Git worktrees, or terminates preview processes. Direct worktree deletion from the picker remains deferred.

## Register an existing server

```sh
./bin/gibbon register \
  --cwd /absolute/path/to/worktree \
  --name "Fix document uploads" \
  --harness codex \
  --url http://localhost:4317 \
  --owner-pid 12345 \
  --json
```

The cwd must be a Git checkout/worktree. Use the actual listener PID, or omit `--owner-pid` if unknown. Existing servers can be registered as above, or launched through the helper with a saved recipe below. Multiple services use `service register --environment ID --key api --name API --url URL`.

Save the returned **binding.id** in the agent’s context. Reuse it with `--binding` on later registration/context calls, or supply a unique stable `--registration-key` for that agent session. A registration without either creates a separate consumer; a cwd alone never claims a particular conversation.

```sh
./bin/gibbon context --cwd /path/to/worktree --binding binding_RETURNED --json
./bin/gibbon events list --binding binding_RETURNED --json
./bin/gibbon events ack --binding binding_RETURNED --event evt_RETURNED --json
```

A browser alias survives restarts and routine agent registration. **Follow agent name** clears it. “Agent update pending” means the notice is durable and hasn’t been handled by every bound consumer. Idle agents aren’t woken up. Conversation-title changes are unsupported in this version.

## Start previews from Chrome

An agent registers the actual foreground start command with the preview. For example, when this matches the project's real dev script:

```sh
./bin/gibbon register --cwd /path/to/worktree --name "Fix uploads" \
  --url http://localhost:4317 \
  --launch '["npm","run","dev","--","--port","4317"]' --json
```

The CLI resolves the executable to an absolute path. Arguments are passed directly, with no shell interpretation. `--launch-cwd` supports a package subdirectory in the same exact Git worktree. Match the real command and fixed port; discovery cannot infer a repeatable recipe. Existing entries need an agent to register one once. Future ordinary preview requests are instructed to save one automatically through the updated skill.

The play button on a stopped/outdated preview starts that stored recipe. Hover it to inspect the command and cwd. A disabled button means no recipe is saved. Starting returns immediately and shows progress; readiness requires a verified listener in the launched process group and an HTTP response. Startup failures retain the entry, recipe, error, and private log path. An occupied port is reused only when it is already a verified healthy server for this exact worktree; otherwise startup fails without launching a duplicate.

The helper's detached process group outlives agent sessions, Chrome, and routine helper restarts. It does not respawn servers automatically forever. Start without Chrome using the returned handles:

```sh
./bin/gibbon service start --service SERVICE_ID --generation GENERATION_ID --launch-id LAUNCH_ID --json
```

## Stop and remove entries

Hover a worktree row and click the trash icon. The confirmation names its registered servers. **Stop and remove** stops verified server processes and removes the Gibbon entry; it does not delete the Git worktree or files. Gibbon-owned launches stop as their verified process group; externally started previews stop only by verified listener PID, so the parent terminal/agent is not terminated.

If ownership cannot be established, a server ignores SIGTERM, or a parent watcher respawns it, the entry remains with an error. Removed worktree identities are excluded from automatic discovery until an agent explicitly registers them again. In-flight health checks cannot restore removed entries. An explicit later registration creates a fresh binding; an old retained binding no longer has an inbox.

CLI equivalents are `./bin/gibbon remove ENVIRONMENT_ID --dry-run --json` to review targets and `./bin/gibbon remove ENVIRONMENT_ID --json` to request stop/removal. `service stop` retains its earlier meaning: record an observed generation exit without sending signals.

## Chrome behavior

- Project headings show worktree counts. Separate clones remain separate groups even when their names match. Every service is visible and clickable.
- Click the caret beside a project name to fold its worktrees. Hover or keyboard-focus a heading to reveal the up/down project-order buttons. Collapse state and project order are saved in this Chrome profile. Search temporarily expands matching groups; clearing it restores your folds.
- Search names, projects, branches, worktree paths, and server names/URLs. Arrow keys follow the rendered worktree order; Enter opens the primary available server; Cmd/Ctrl+Enter opens a new tab. Cmd/Ctrl+click a server for a new tab.
- In the popup, opening focuses the most recently used tab tracked for that exact environment, service, and server generation, including its owning window. Deep links and draft forms are preserved.
- A port change creates a new generation. Existing tabs stay where they are; the picker indicates an older tab and opens the current target separately.
- Gibbon never adopts an unrelated tab just because its URL matches. Tab mappings survive worker suspension, are reconciled against real tabs, and reset with the browser/extension session. Restored tabs after a full restart may require a fresh Gibbon tab.
- **HTTP reachable** requires matching listener ownership and an HTTP response. It is not an application readiness claim. Unknown ownership is **Unverified** and can be opened explicitly. A known stale owner disables opening until re-registration.

The extension needs `nativeMessaging`, `storage`, and `tabs`. It reads tab URLs to reconcile only its own mappings; it does not read page content, cookies, conversations, or transmit browser history. The helper accepts only loopback HTTP(S) targets without URL credentials, registered explicitly or discovered from verified Git-worktree listeners.

## Optional MCP

The portable skill and CLI are sufficient. `./bin/gibbon install --dry-run --json` also prints an exact MCP `command`/`args` object for your harness. Configure it through the harness’s normal MCP settings. This example is equivalent:

```json
{
  "mcpServers": {
    "gibbon": {
      "command": "/absolute/path/to/gibbon/bin/gibbon",
      "args": ["mcp"]
    }
  }
}
```

MCP tools use the same validation, SQLite registry, and per-binding inbox as the CLI. Configuration formats differ by harness; the installer doesn’t edit them. There are no hooks or private harness database writes.

## Try two worktrees

```sh
npm run demo
```

This creates a disposable Git repository with two worktrees and real HTTP servers on OS-assigned ports. Each app displays its environment ID. Open both in Gibbon, type into the sample input, switch away/back, then rename one entry and run the printed inbox command. Ctrl+C stops only the demo’s own servers and removes its fixture worktrees. The helper removes those missing fixture entries automatically; registry cleanup never removes real worktrees.

## Development and checks

```sh
npm run check          # TypeScript
npm test               # SQLite, real Git worktrees, identity, retry/conflict, inbox, framing, installer, tab behavior
npm run test:smoke     # Real Unix socket, two HTTP processes, native bridge, rename, restart, inbox/ack
npm run test:browser   # Isolated Chromium popup + dashboard UI and real registry
npm run test:new-tab   # Actual paired extensions, optional override, tracked drafts, responsive layouts
npm run test:discovery # Live listener discovery without explicit registration, disappearance, missing worktree cleanup
npm run test:services  # Real detached framework child, HTTP verification, reuse, stop/remove, files preserved
./bin/gibbon doctor --json
```

Browser tests use the matching Playwright Chromium build (`npx playwright install chromium` if missing) and never your personal Chrome profile. The UI test’s transport adapter is not bundled into the extension. The smoke test validates the actual native framing/bridge separately; manually loading the extension is still the final check of Chrome’s host registration.

Set `GIBBON_HOME=/some/private/path` to isolate state for development. `./bin/gibbon daemon serve` runs the helper in the foreground. The normal data location is `~/.local/share/gibbon`; the Unix socket and singleton lock live in a private per-user temporary directory. The database uses SQLite WAL. Native/MCP stdout contains protocol messages only.

Troubleshooting: “host not found” → install and reload; version mismatch → rebuild and reload; unverified preview → supply the actual listener PID, check cwd and `lsof`; helper unavailable → run `daemon serve` and inspect `daemon.log` in the state directory. A sandbox that prohibits local sockets, process inspection, or launching Chromium cannot run the live helper/browser checks; run them in a normal terminal.

```sh
./bin/gibbon uninstall --dry-run
./bin/gibbon uninstall
```

Uninstall removes only unchanged files listed in the installation receipt. Modified skills, unrelated settings, registry data, and preview processes are preserved.

See [the implementation decisions](docs/architecture.md), [compatibility notes](docs/compatibility.json), and [roadmap](docs/roadmap.md).
