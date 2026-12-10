# Optional New Tab and full-page previews

Implemented December 9, 2026. The main extension remains the owner of native messaging, tab mappings, project preferences and the existing helper. A separate, optional Chrome extension supplies New Tab. There is no registry/schema migration, new helper, hosted page, or change to server lifecycle operations.

## Why two extensions

Chrome declares New Tab replacement with the manifest's `chrome_url_overrides.newtab`. It has no documented runtime switch for withdrawing that declaration. Hiding Gibbon or redirecting a New Tab page would still claim the override and would not preserve another provider.

The main manifest deliberately has **no override**. The optional package alone declares it. Users enable/disable/remove that add-on through Chrome, which controls provider precedence. Gibbon does not request `management`, install/enable extensions programmatically, imitate Chrome's page, or redirect a claimed New Tab to another extension.

This adds one optional installation step, but avoids split identities, separate registries or a migration between mutually exclusive main-extension variants. For store distribution, plan two listings and establish both production IDs and allowlists together. The development public keys stabilize these unpacked IDs; they do not reserve future store identities.

| Choice | Main toolbar setting | Optional New Tab add-on |
| --- | --- | --- |
| Popup only | Compact popup | Disabled or absent; existing New Tab provider remains |
| New Tab only | Full page | Enabled; the toolbar/shortcut can also open a full page |
| Both | Compact popup | Enabled |
| Full page without replacing New Tab | Full page | Disabled or absent |

Settings reports whether the add-on answers a presence check. This is **not** proof it is Chrome's winning provider when other overrides are enabled. No switch pretends to opt out: disable/remove the add-on in Chrome, and re-enable the preferred provider there if Chrome requires it. Incognito New Tab is not overridden.

## Development use

Build in an isolated checkout/worktree if the active install points at another checkout's `dist`. `npm run build` produces:

- `dist/extension`: main extension, popup, dashboard and settings.
- `dist/extension-new-tab`: optional add-on, containing the same dashboard resources.

Load main first with **Load unpacked**, then optionally load the add-on. Use popup **Full page ↗** to try the dashboard without installing the add-on. **Settings** chooses the toolbar behavior and explains all three product modes. Chrome's extension options also open these settings, so they remain reachable with the popup disabled.

The normal source install still needs the native helper and matching main-extension build. Do not install/refresh from a test worktree unless intentionally promoting it: that would repoint the active native host and agent instructions. No refresh, personal Chrome extension reload, or native-host registration change was performed for this implementation.

## Page and tab behavior

The dashboard keeps the backlit canopy artwork in a top banner at every screen width, with a centered responsive reading column below it. Project/task names wrap; popup sizing stays fixed at 448 px. No product-title header or marketing banner copy has returned. Rename, collapse/order/search, all services, saved-command starts and stop/remove share the popup's existing renderer and helper protocol.

A normal dashboard selection navigates that dashboard tab to the canonical registered preview and records the exact environment/service/generation mapping. It leaves other tracked drafts untouched. The overlapping-tabs control explicitly jumps to the most recently used tracked tab for the current service generation, focusing its window and preserving deep navigation/draft state. Alt+Enter in search does the same. Cmd/Ctrl+Enter, Cmd/Ctrl+click and the outward arrow create a new tracked tab. Popup selection retains its existing focus/reuse behavior.

The worker fetches canonical registry state, checks the requested generation and lifecycle/ownership state, and ignores supplied URLs or tab IDs. Replacing a dashboard uses the authenticated sender's tab ID, then rechecks its actual URL/pending URL immediately before navigation. A tab that navigated away is never overwritten. Old generations keep their mappings and tabs; matching URLs never establish ownership.

The main extension accepts external messages only from the paired companion ID's top-level dashboard. The companion has no tabs, storage, native-messaging, host, or management permissions. It delegates reads and existing browser mutations to main via a narrow validated dispatcher; preferences and tab mappings live only in main's storage. Arbitrary websites and other extensions cannot call this interface. No web-accessible resources or content scripts are needed.

Neither full-page HTML nor its initialization autofocuses search. Chrome retains its normal initial address-bar focus; click or Tab into the page, then use `/` to search. First paint is bundled HTML/CSS/artwork; preferences and helper state arrive asynchronously. Hidden pages do not poll. Visible pages refresh on visibility/focus, every 15 seconds when idle, and every second during lifecycle operations. Dialogs hold refresh while being edited. Periodic renders retain focused project/row controls.

## Verification

Use `npm test`, `npm run test:browser`, `npm run test:new-tab`, `npm run test:services`, `npm run test:smoke`, and `npm run test:discovery` after building. All use disposable data/profiles; none refreshes the active installation.

The new extension integration check runs both actual packages in disposable Playwright Chromium profiles. Only native messaging is replaced with a read-only snapshot from a real fixture registry. A test-only controller extension uses management permission to toggle the packages; that controller and permission are never bundled with Gibbon. It verifies an existing provider before opt-in and after opt-out, real cross-extension dispatch, current-tab navigation, a deep-linked unsaved draft, shared preferences, toolbar popup/page choices, missing-main recovery, no initial page autofocus, and no horizontal overflow at 1440/1024/768/390/320 px. Production HTML/CSS screenshots are generated under `.test-output` and representative wide/narrow captures are saved beside this document.

The browser UI test runs the shared real-registry rename/inbox, secondary-service, saved-start failure/retry and stop/remove flows against both popup and dashboard. It also checks hidden refresh suppression and action-focus retention. The separate native smoke test and real-process lifecycle/discovery checks cover the unchanged helper transport and process boundaries.

The real extension test does not connect the personal Chrome native-host registration or type into Chrome's actual omnibox after a physical Cmd+T. Those remain a promotion smoke check; the official focus rule, absence of autofocus and loaded override routing are verified independently. The active install remains unchanged.

## Official constraints checked

- [Override Chrome pages](https://developer.chrome.com/docs/extensions/develop/ui/override-chrome-pages): manifest declaration, initial address-bar focus, fast loading, and Incognito limitation.
- [Action API](https://developer.chrome.com/docs/extensions/reference/api/action): `setPopup` with an empty string enables `onClicked`, used for full-page toolbar access.
- [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs): create/update tab operations and the meaning of the existing `tabs` permission.
- [External connections](https://developer.chrome.com/docs/extensions/reference/manifest/externally-connectable) and [cross-extension messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#external): exact extension-ID allowlists, no allowed website matches, and sender validation.
