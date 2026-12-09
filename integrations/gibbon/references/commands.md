# Commands

In an installed skill, replace `GIBBON` below with `@GIBBON_CLI@` (already shell-quoted). In the source checkout use `./bin/gibbon`. Always use the actual worktree cwd, not the Gibbon project’s cwd.

```sh
GIBBON context --cwd /path/to/worktree --binding binding_RETURNED --json
GIBBON register --cwd /path/to/worktree --name "Fix document uploads" --harness codex --url http://localhost:4317 --owner-pid 12345 --json
```

Save the actual foreground launch recipe at the same time:

```sh
GIBBON register --cwd /path/to/worktree --name "Fix document uploads" --harness codex --registration-key UNIQUE_SESSION_KEY --url http://localhost:4317 --launch '["npm","run","dev","--","--port","4317"]' --json
GIBBON service start --service svc_RETURNED --generation gen_RETURNED --launch-id LAUNCH_ID_RETURNED --json
```

`--launch` is JSON argv, not shell text. The CLI resolves its first item to an absolute executable using the agent's PATH. `--launch-cwd PATH` selects a package subdirectory in the same Git worktree. Match the project's actual CLI/port flags; the npm example is not universal. MCP registration uses `launch: { executable: ABSOLUTE_PATH, args: [...], cwd: ACTUAL_CWD }`.

The helper runs the command detached with private stdout/stderr logs. Starting returns immediately; pull context until `startup` clears and HTTP is verified, or inspect `startup.error` and `startup.logPath`. A busy port never triggers a duplicate launch or a guessed alternative port. Passing no recipe preserves the existing one; `--clear-launch` explicitly removes it. A missing recipe requires the agent to supply a real command before Chrome can start it.

Omit `--binding` on the first context lookup. Retain the registration’s returned `binding.id`; supply `--binding` on later registrations and context calls. Registration without a binding or stable `--registration-key` creates a separate provisional consumer each time. Use `--harness claude` for Claude Code. A worktree can have several explicit bindings.

Register a second service or replace its target:

```sh
GIBBON service register --environment env_RETURNED --key api --name API --url http://localhost:4318 --owner-pid 12346 --json
GIBBON events list --binding binding_RETURNED --json
GIBBON events ack --binding binding_RETURNED --event evt_RETURNED --outcome handled --json
GIBBON service stop --service svc_RETURNED --generation gen_RETURNED --json
GIBBON doctor --json
```

For an explicit user request to stop servers and remove a picker entry, `GIBBON remove ENV_ID --dry-run --json` shows the current targets; `GIBBON remove ENV_ID --json` requests the operation. It preserves the Git worktree/files. Context/list shows `removal.status` while stopping or an error if ownership or shutdown cannot be established. Do not substitute this for the metadata-only `service stop` command used after observing an exit.

Only pass known listener PIDs. Framework launchers sometimes spawn another process; do not invent a PID. Unverified previews can be opened explicitly by the user. A verified PID needs its start identity, listener port, and working directory to match; HTTP reachability is separate from app readiness.

`context` returns up to 50 pending notices. If `hasMore` is true, read additional pages with `events list --after NEXT_CURSOR`; acknowledge exact event IDs. Each binding has independent acknowledgments.

`rename ENV_ID "New name" --expected-revision N` pins an explicit user-requested name. `follow ENV_ID --expected-revision N` clears the alias. Routine agent suggestions cannot clear aliases. A stale revision returns `CONFLICT`; refresh context before retrying. Mutation retries may reuse `--idempotency-key UNIQUE_KEY` with identical parameters.

Use the project’s normal command to start a server, then register its actual URL as part of the same task. On macOS, the helper also inventories this user’s TCP listeners periodically and discovers HTTP(S) servers with verified Git-worktree ownership. It does not scan a range of ports. Discovery does not create an agent binding; explicitly register to add a task name and this agent’s exact inbox. Remote/tunneled previews are not supported; only `localhost`, `127.0.0.1`, and `[::1]` HTTP(S) URLs are accepted.

## Optional MCP

Start `GIBBON mcp` as a stdio server using the harness’s normal MCP configuration. The installer prints an exact command/args snippet. Tools share the same validation and registry as the CLI. `gibbon_register_environment` returns a binding; `gibbon_register_service` adds the actual server; `gibbon_get_context` with the binding returns pending notices; `gibbon_acknowledge_events` records handling. No hook or harness database edits are needed.

## Diagnostics

If Chrome says “native messaging host not found”, run the installation command printed in the project README and reload the extension. `doctor` reports the expected extension ID and native-host registration. If the helper is unavailable, `daemon serve` runs it in the foreground and reports errors. Never kill unrelated dev servers to recover a port.

After changing Gibbon source, run `npm run refresh` in its checkout, then click **Reload** on Gibbon at `chrome://extensions`. This rebuilds, updates only owned installer files, and restarts only the verified Gibbon helper. `GIBBON daemon restart` restarts the helper without rebuilding. Diagnostics include app version, immutable build ID, and the most recent discovery result. Normal updates preserve the fixed extension ID and registry.
