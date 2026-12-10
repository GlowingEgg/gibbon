# Shadow and light

The supplied `gibbon-ui.png` is the visual reference, with `glyph.png` supplying the toolbar silhouette. The product logo/title/helper-status row and large banner/copy are omitted as requested. A small backlit vignette sits beside search. All interface text and controls remain native HTML.

## System

- White paper (`#fff`), near-black text (`#101010`), gray secondary text (`#5e5e5e`), gray rules (`#c8c8c8`), and a pale gray selection (`#ededed`) with a 3 px black rail.
- Georgia for project headings; system sans serif for worktree names, URLs, controls, and counts.
- A 448 px popup, 60 px square backlit vignette beside outlined search, collapsible project lists, compact worktree rows, and a quiet keyboard/settings footer. The list scrolls within a 440 px limit so a full popup stays within 600 px. The document sets its own width instead of limiting itself to Chrome's initial popup viewport.
- Branch, open, start, remove, rename, search, collapse, project-order, settings, and keyboard symbols use monochrome SVGs. Rename, remove, and ordering controls appear on hover/focus and remain visible on devices without hover. Start remains visible beside unavailable servers.
- Primary server URLs sit directly below worktree names; additional services stay visible beneath the row. Health is conveyed through the dot, disabled state, and descriptive tooltip. Pinned aliases and pending notices remain supported.

## Assets

`extension/assets/canopy.png` is the standalone scene used by the compact vignette. CSS framing keeps the illuminated monkey and branch visible at 60 × 60 px. It was created from the supplied visual references with the built-in image tool, using this brief: retain the fuzzy hooked-arm gibbon silhouette standing on a diagonal branch, strong white backlight and forest haze, a dark left half for live copy, a white mist transition below, and no text, branding, window frame, or interface controls.

`extension/assets/glyph.png` preserves the supplied glyph. The checked-in `extension/icon16.png`, `icon32.png`, `icon48.png`, and `icon128.png` are resized versions used by Chrome. The build copies these assets without requiring a system image tool or image-processing dependency. The manifest key and extension ID are unchanged.

## Visual review

The in-app browser rendered the actual popup HTML/CSS/JS with an isolated sample transport served from a temporary local preview. This checks the product surface without changing the real registry or opening application servers. The final screenshots are `docs/popup-preview.png` and `docs/remove-preview.png`.

The reference and successive screenshots were inspected directly. The compact popup was reviewed at 448 × 600, with a four-worktree example measuring about 417 px tall. The lifecycle screenshot shows three sample worktrees in a 448 px wide surface. It retains the fixed document width and the Chrome viewport-clamp fix.

| Comparison | Final result |
| --- | --- |
| Palette | Replaced the old cream/green surfaces with the reference's black, white, and gray. |
| Artwork | Preserved the backlit hooked-arm silhouette, branch, soft haze, and black/white contrast in a small square beside search. |
| Typography | Retained serif project headings and compact sans-serif worktree/URL text; removed the headline. |
| Groups and rows | Preserved counts, rules, branch symbols, URLs, open arrows, and the selection rail. Added a collapse caret and quiet up/down ordering buttons. |
| Search and footer | Matched the outlined rounded search, slash keycap, directional keycaps, and settings treatment. |
| Branding and copy | Removed the product title/status row, headline, and supporting copy. Search says “Find a worktree…”. No marketing copy. |

The reference is a visual guideline rather than a raster overlay. Intentional differences are the requested missing branding/banner, the small vignette, collapse/order controls, spacing suited to a usable extension popup, hover/focus rename access, real pending/pinned notices, and extra rows when a worktree has multiple services.

Verified in the live browser preview: grouping, search, keyboard selection, rename/save, primary and secondary server dispatch, stopped-server disabling, saved-command Start with pending/ready states, failed-start disabling and successful retry, missing-command disabling, removal cancellation, and confirmed removal with pending/completed states. The build, TypeScript check, syntax checks, and all 49 automated tests pass. The isolated Chromium UI test has also been updated; this session's Chromium launch restriction remains separate from the successful in-app browser review. The user reported that the separate real-process `npm run test:services` check passed from a normal Terminal.

## Project preferences

Collapse state and manual project order are saved with canonical project keys in this Chrome profile's local storage. Heading carets fold the entire worktree/service list. Hover/focus reveals adjacent up/down project controls; touch devices show them without hover. New projects appear after the saved order.

Search temporarily expands matching groups and disables folding/reordering until cleared, preserving saved preferences. Keyboard selection follows the actual visible group order and skips folded content. Folding every group keeps headings visible without showing a false empty-registry message. Project controls retain focus across rendering and periodic snapshots.

The live browser check verified collapse across reload, search reveal/restoration, keyboard navigation excluding folded rows, reordering across reload, and the all-collapsed state.

## Remembered server state

“Outdated server” labels a stored listener whose process ownership can no longer be verified. Common causes are exit/restart, port reuse, a changed working directory, or unavailable process inspection. Opening is disabled so a stale registration cannot send the user to another app on the same port. Manually registered metadata remains until its worktree disappears or it is refreshed by explicit registration; listener discovery removes disappeared automatic services.

## Server controls

Unavailable servers show a small Start triangle. It runs the command saved by the agent for that exact service; entries without a recipe have a disabled triangle with an explanatory tooltip. Starting disables Open until the helper verifies both the new process group and HTTP response. Progress and errors stay with the row; the error tooltip includes the private log path.

The worktree trash control opens a confirmation that lists its registered servers and explicitly says files are kept. Cancel has initial focus. Confirming keeps the row visible as “Stopping servers…” until the helper verifies the stop and removes its metadata. A failed stop keeps the entry and its diagnostic. Removed entries stay excluded from automatic discovery until an agent explicitly registers them again.

## Full-page surface — December 9

The compact popup keeps its original proportions and adds a quiet Full page link. The dashboard keeps the existing backlit gibbon artwork in a top banner at every screen width, with a centered, naturally scrolling project column below it. The banner scales from 160 to 280 px tall and fades into the page. On narrower screens row controls move beneath wrapping names. There is no restored product-title row or banner copy. Both surfaces share the same renderer, dialogs and preferences.

The main page and optional companion page use the same bundled dashboard resources. Search has no page autofocus; visible/hidden refresh scheduling and keyboard-focus retention account for long-lived tabs. The overlapping-tabs control returns to a tracked current-generation preview; the primary selection consumes the dashboard tab. See [decisions and mode setup](new-tab.md).

Actual extension screenshots were inspected at 1440 px and 320 px, with no horizontal overflow also checked at 1024/768/390 px. The separate browser suite exercised both popup and dashboard against a disposable real registry, including rename, collapse/reorder, search, secondary services, start failure/retry and removal. Reference captures: [wide dashboard](dashboard-wide.png) and [narrow dashboard](dashboard-narrow.png).
