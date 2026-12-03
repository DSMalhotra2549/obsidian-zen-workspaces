# Zen Workspaces: working notes (as of 2026-11-30)

## Status
- v0.3.0, all code committed on `main` and pushed to https://github.com/DSMalhotra2549/obsidian-zen-workspaces (public).
- Installed in the vault: `G:\My Drive\Everything\.obsidian\plugins\zen-workspaces\`.
- Workflow: edit `main.ts` / `styles.css` → `npm run build` → copy `main.js`, `styles.css`, `manifest.json` into the vault plugin folder → reload plugin → commit.
- Safety nets: git history; full vault zip at `backups\Everything-2026-11-30.zip` (gitignored, kept off Google Drive);
  the plugin's own backups in `.obsidian\plugins\zen-workspaces\backups\`.

## Tested and working
Ribbon strip, switching, splits, restart persistence, themes/colors/icons, edit dialog, hover card (instant, clickable tabs,
recently closed), name flash, switch animation, drag-reorder, drag tab / explorer file onto icon, rename/delete fixing,
duplicate-tab warning, per-workspace sidebars (panels + width), duplicate, archive, time tracking,
switcher tab search (status-bar switcher, not Ctrl+O).

## Notes on v0.3.0
- User confirmed faster switching + scroll restore work. v0.3.0 (2026-11-30): scroll/cursor kept per tab; data.json only written when changed (1.5s debounce),
  sync write on quit; switching swaps only the main area (sidebars untouched) and keeps the last N
  workspaces loaded in the background ("Keep workspaces loaded", default 3, 0 = off). Falls back to
  changeLayout if internals change. Still worth watching: editors look right after switching back (size/scroll),
  undo history survives, moving a tab into a loaded workspace shows it, memory with many tabs.

## Fix 2026-12-04 (user confirmed working)
- Theme / light-dark changed via Obsidian's Settings → Appearance is now saved to the current workspace
  (`css-change` → `adoptAppearance`). Before, only the Edit dialog saved it, so it reverted on switching back.

## Rejected by the user: don't re-add
Essentials, tab-bar tint / colored top line, background gradient, inactive color dot, strip-location toggle,
Windows-Explorer (OS) file drops onto icons, home folders per workspace, per-workspace CSS snippets, workspace groups.

### Ideas for later (suggested 2026-11-30, user parked them: "veering into over-engineering")
Don't push these; only bring up if the user asks what's next.
- Preload on hover: start building a not-yet-loaded workspace when the mouse rests on its icon, so the click is instant.
- Warm-up after launch: quietly load the most recent workspaces a few seconds after startup (when idle).
- Swipe to switch: scroll / trackpad horizontal swipe over the strip cycles workspaces (Zen-style).
- Save position more often: light periodic capture of scroll/cursor (only when changed) for crash safety.

## Next steps (not started)
### Publish to community plugins
1. Add MIT `LICENSE`.
2. Remove hardcoded styling (guideline "no `el.style.*`"): `--ws-color` via `setCssProps`, hover/flash positions,
   and the injected `<style>` for the accent color.
3. Consider splitting `main.ts` into files; check `minAppVersion`; add a screenshot/GIF to the README.
4. GitHub Action for releases (tag = version, e.g. `0.2.0`, no "v"; assets main.js, manifest.json, styles.css; attestations).
5. User submits at https://community.obsidian.md (Obsidian account + link GitHub → "Add your plugin"); automated review.
- Risk: undocumented internals (theme switching, sidebar size/selection, tab drag detection, ribbon placement) may get review pushback.

### Mobile support (if wanted)
Strip at the top of the left drawer + toolbar button; tap to switch, long-press for tabs/menu; no drag-and-drop
(use the "Move tab" command); disable per-workspace sidebars and the recent overlay on mobile; **store tab layouts
per device** (desktop and phone share data.json via sync and would overwrite each other). Set `isDesktopOnly: false`.
Open question: how does the vault sync to the phone?
