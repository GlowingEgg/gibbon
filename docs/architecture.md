# Implementation decisions — 0.2

The original specification is broader than the first useful product. This build keeps the named-server picker and a real, durable browser-to-agent rename workflow. It defers integrations that need client-specific evidence.

## Shape

A TypeScript helper owns one SQLite database. CLI, stdio MCP, and a Chrome Native Messaging host share one versioned Zod-validated request protocol. The Chrome MV3 popup uses plain HTML/CSS/JavaScript. It talks to its service worker; the worker uses the native host, which forwards a bounded request over the private Unix socket. The native host only exposes the picker’s narrow read/rename operations.

No HTTP control endpoint is exposed. The native host uses an exact extension-origin allowlist and the installer records an absolute Node executable path. A checked-in public manifest key gives unpacked builds a stable extension ID. This public key is an identity aid, not a secret or authentication against other local programs; local same-user programs are trusted.

## Identity and delivery

Canonical Git common directory distinguishes local clones. Canonical Git directory/worktree paths plus inode/birth identity conservatively distinguish checkouts. Detached HEAD is supported. Missing or replaced identities are removed from registry metadata on requests and helper maintenance; inaccessible paths survive. Cleanup removes dependent rows and cached replies in a transaction, and an in-flight health result cannot restore a removed service. A moved or recreated path becomes a new identity. Verified relocation is deferred.

Services use stable keys within an environment and replaceable generations. Listener PID plus process start/command identity, listener-port evidence, and listener cwd are required to verify ownership. An unavailable inspector yields unverified state. Each probe separates HTTP reachability from ownership, does not follow redirects, and expires its verification lease. Old leases are invalidated at helper startup. This is process evidence, not a cryptographic application identity.

Aliases override agent suggestions. Display edits use expected revisions. Every mutation, its event, all explicit consumer deliveries, and the idempotency result commit in one synchronous SQLite transaction. Inbox reads mark delivery observed and retain notices until explicit handling; each binding acknowledges independently. Exact harness session IDs are deliberately not claimed. Stable registration keys and returned provisional binding handles scope consumers.

The browser never sends arbitrary commands, URLs, or conversation-title writes. Opens use the current registered service after fetching canonical state. Tab references live in session storage and include environment/service/generation IDs. No URL-based adoption or automatic navigation on port changes. Per-profile tab state is independent; CLI-driven browser focus and multi-profile routing are deferred.

## Deliberate simplifications

- One package and native SQLite from Node 22; no native driver build, monorepo, React, or bundler. SQLite remains an experimental Node API on the tested runtime; launchers suppress only that warning so protocol stdout stays clean.
- The helper auto-starts detached on demand instead of installing a LaunchAgent. Chrome can close without terminating it. Once started, a five-second maintenance loop runs independently of client activity. It prunes missing/replaced worktrees and inventories only this user’s TCP listeners. At most 24 endpoints are checked per scan with four concurrent workers and rotating batches. A new entry requires real Git identity, verified listener ownership (including exact Git root), and an HTTP response; discovery creates no agent binding. Failed inventories do not prune discovered services. Explicit registration takes ownership of discovered service metadata.
- The popup refreshes every five seconds and reads paginated cached state immediately. No subscription protocol or push bus. Manual-service health inspection runs on demand with four concurrent probes; oldest checks go first. Discovery performs separate bounded checks during maintenance. Large registries take longer to check every service; expired leases display unverified. Application readiness rules and visible/idle scheduling are deferred.
- Skills install as owned files; no hooks, AGENTS.md modifications, MCP config edits, transcript reads, or private harness database writes. Live delivery/conversation-title writes explicitly report unsupported.
- Direct loopback URLs only. No named DNS, proxy, Portless, tunneling, HTTPS trust installation, managed launch, or start/stop process controls. `service stop` records an observed generation exit; it never kills anything.
- App version and a content-based build ID are captured once per process. The extension sends its build ID; the native bridge/CLI checks the running helper before forwarding work. Mismatches require a refresh/reload. `daemon restart` verifies the private-socket responder, lock PID, process start identity, and Gibbon command before signaling only the helper. The installer receipt records its root and build.
- Events/idempotency records for existing environments are retained in this initial schema; cleanup removes obsolete environment records. An additive request-target column scopes cleanup and upgrades original schema-1 databases without a wipe. Automated compaction, archive UI, migrations beyond schema 1, packaging outside a fixed source checkout, and Windows/Linux support need follow-up work.

## Verification boundary

The unit/integration checks use real SQLite and disposable Git worktrees; tab behavior uses a Chrome API test double. The popup test runs actual Chromium rendering and UI logic against the registry with a test-only IPC adapter. The separate smoke test uses actual helper/native-host processes and two fixture HTTP servers. Neither modifies user conversations or personal browser settings.

December 8, 2026 verification: the agent session passed TypeScript and the automated registry/discovery/grouping/bridge/tab tests. Automatic discovery tests use injected process/HTTP evidence plus real Git/SQLite. The live smoke and Chromium UI checks were attempted and blocked by Unix-socket EPERM and Chromium Mach-port permissions. The real repository is initialized, but this session cannot write its protected `.git` metadata. Installed bridge/skill refresh and helper restart must run from a normal terminal when home/socket permissions deny them. These restrictions do not establish a live discovery or installed-extension pass. `test:discovery` exercises real listener inventory, automatic registration without a picker, safe helper restart, listener exit, and missing-worktree cleanup in a normal terminal.

Primary interface references: [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [Claude Code skills](https://code.claude.com/docs/en/skills), and [MCP stdio transport](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports).
