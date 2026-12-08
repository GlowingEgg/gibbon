# Shadow and light

The supplied `gibbon-ui.png` is the visual reference, with `glyph.png` supplying the toolbar silhouette. The top product logo/title/helper-status row is deliberately omitted as requested. All interface text and controls remain native HTML.

## System

- White paper (`#fff`), near-black text (`#101010`), gray secondary text (`#5e5e5e`), gray rules (`#c8c8c8`), and a pale gray selection (`#ededed`) with a 3 px black rail.
- Georgia for the two-line headline and project headings; system sans serif for worktree names, URLs, controls, and counts.
- A 448 px popup, 206 px illustrated hero, outlined search, open project lists, compact worktree rows, and a quiet keyboard/settings footer. The list scrolls within a 310 px limit so a full popup stays within 600 px. The document sets its own width instead of limiting itself to Chrome's initial popup viewport.
- Branch, open, rename, search, settings, and keyboard symbols use monochrome SVGs. Rename appears on hover/focus and remains visible on devices without hover.
- Primary server URLs sit directly below worktree names; additional services stay visible beneath the row. Health is conveyed through the dot, disabled state, and descriptive tooltip. Pinned aliases and pending notices remain supported.

## Assets

`extension/assets/canopy.png` is the standalone hero background. It was created from the supplied visual references with the built-in image tool, using this brief: retain the fuzzy hooked-arm gibbon silhouette standing on a diagonal branch, strong white backlight and forest haze, a dark left half for live copy, a white mist transition below, and no text, branding, window frame, or interface controls.

`extension/assets/glyph.png` preserves the supplied glyph. The checked-in `extension/icon16.png`, `icon32.png`, `icon48.png`, and `icon128.png` are resized versions used by Chrome. The build copies these assets without requiring a system image tool or image-processing dependency. The manifest key and extension ID are unchanged.

## Visual review

The in-app browser rendered the actual popup HTML/CSS/JS with an isolated sample transport served from a temporary local preview. This checks the product surface without changing the real registry or opening application servers. The final screenshot is `docs/popup-preview.png`.

Both the supplied reference and initial screenshot were inspected directly. The original 448 × 600 design and a 320 × 600 narrow viewport were checked during the redesign. The installed popup now uses a fixed 448 px document width, reduced from the briefly tried 672 px, with the Chrome viewport clamp removed.

| Comparison | Final result |
| --- | --- |
| Palette | Replaced the old cream/green surfaces with the reference's black, white, and gray. |
| Artwork | Preserved the backlit hooked-arm silhouette, right-side composition, dark copy area, branch, and white transition. |
| Typography | Matched the serif headline/project hierarchy and compact sans-serif worktree/URL treatment. |
| Groups and rows | Preserved project counts, rules, branch symbols, visible URLs, open arrows, and the black selection rail. |
| Search and footer | Matched the outlined rounded search, slash keycap, directional keycaps, and settings treatment. |
| Branding and copy | Removed the entire product title/status row; retained “Your work, within reach.” and “Pick up where you left off.” Search now says “Find a worktree…”. No added marketing copy. |

The reference is a visual guideline rather than a raster overlay. Intentional differences are the requested missing branding row, spacing suited to a usable extension popup, hover/focus rename access, real pending/pinned notices, and extra rows when a worktree has multiple services.

Verified in the live browser preview: project grouping, search, keyboard selection, rename/save with focus returning to search, primary and secondary server dispatch, stopped-server disabling, and the narrow layout. The build, TypeScript check, syntax checks, and all 31 automated tests pass. The existing isolated Chromium UI test has been updated for the new row anatomy; this session's Chromium launch restriction remains separate from the successful in-app browser review.
