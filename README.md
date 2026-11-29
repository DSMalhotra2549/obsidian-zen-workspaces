# Zen Workspaces (Obsidian plugin)

Zen-browser-style workspaces: each workspace is a live set of tabs that saves itself.
Switching swaps the tabs (and sidebar state) instantly.

## Use
- **Strip in the left ribbon**: click an icon to switch, scroll to cycle, `+` for new, right-click to edit / duplicate / reorder / archive / delete. Drag icons to reorder.
- **Hover an icon** for its tabs and recently closed tabs; click one to jump straight to it.
- **Drag a tab or an explorer file onto an icon** to move/open it in that workspace.
- **Status bar** shows the current workspace; click it for the switcher (1–9 jump; type to also find open tabs in any workspace).
- **Edit dialog**: name, icon picker, color, per-workspace theme and light/dark mode.
- **Settings → Zen Workspaces**: manage workspaces and archived ones, toggles, default theme, backups.

Commands (bind hotkeys in Settings → Hotkeys): switch / find open tab, last-used workspace (tap to bounce,
hold the modifier for a list), next / previous, switch to 1–9, new, duplicate, edit, archive, delete,
move current tab, reopen closed tab, close unpinned tabs, back up now, restore from backup, set default theme.

## Build / install
    npm install
    npm run build
Copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/zen-workspaces/`, then enable it in Community plugins.

## How it works
- Each workspace stores its serialized main layout (`workspace.getLayout().main`) in the plugin's `data.json`,
  auto-saved (debounced) on every layout change. Switching captures the current one and applies the target via `changeLayout`.
- Sidebars aren't rebuilt: per workspace we remember which panel is selected in each sidebar tab group, collapsed state and width.
- Renames / deletes are applied to the saved layouts of the other workspaces.
- Backups: timestamped copies of `data.json` in the plugin's `backups/` folder (startup, every 30 min, before delete/restore; newest 30 kept).
- A few features use undocumented Obsidian internals (theme switching, sidebar sizing/selection, tab drag detection); all are guarded.
