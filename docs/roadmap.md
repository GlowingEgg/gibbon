# Gibbon roadmap

## Next: picker polish

- Refine project/worktree/server hierarchy, spacing, selection, and keyboard navigation using the real multi-project picker.
- Make discovered-server names and ownership/readiness states easier to read at a glance.
- Review long paths, duplicate project names, many projects, empty states, loading, and errors.
- Keep all service links visible and preserve user-pinned aliases.
- Decide separately whether the picker should offer actual worktree archival/deletion, with an explicit reviewable action. Automatic cleanup removes only registry metadata; explicit Stop and remove also stops verified preview processes and preserves files.

## Then: an installed release for friends

Goal: installation and normal use without a source checkout, Node installation, terminal commands, developer mode, or manual bridge configuration.

1. Package the companion independently of this repository path. Bundle a supported runtime and resources; choose a stable Application Support layout and launch/update ownership.
2. Build a signed and notarized macOS companion installer/app. Register the native host using owned, uninstallable files and start maintenance after onboarding/login with a normal macOS lifecycle.
3. Ship the extension through the Chrome Web Store. Plan production extension-ID/public-key ownership before release; preserve the local development identity used today.
4. Add onboarding that installs/connects the companion, checks browser permissions and helper compatibility, explains preview discovery, and verifies a working preview without CLI steps.
5. Define extension/helper protocol and storage compatibility, release version ownership, data migration/backups, rollback, update notifications, and signed companion updates.
6. Exercise clean installation, upgrade, restart/login, checkout removal, uninstall, and recovery on another Mac. Give friends a short download → install → open-Gibbon path.

Do not publish or begin the full packaging build during the current picker iteration. Finish and review the UI first.

## Later

- Event/idempotency retention and compaction for long-lived installations.
- Large listener inventories, discovery scheduling/backoff, named URLs/proxies, and local HTTPS ergonomics.
- Extend the saved-recipe start and verified stop/remove controls with log rotation, more launch environments, and optional user-controlled restart policies.
- Evidence-based public harness integrations for richer task/session metadata. No private database writes or invented conversation-title APIs.
- Windows/Linux support and release testing once the macOS install is solid.
