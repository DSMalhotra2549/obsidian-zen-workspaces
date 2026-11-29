# Zen Workspaces (Obsidian plugin)

Zen-browser-style workspaces: each workspace is a live set of tabs that saves itself.
Switching swaps the main-area tabs instantly; sidebars are left alone.

## Use
- Strip at the bottom of the left sidebar: click to switch, scroll wheel to cycle, `+` for new, right-click to edit/reorder/delete.
- Status bar shows the current workspace; click it for a quick switcher.
- Commands (bind hotkeys in Settings → Hotkeys): Next / Previous workspace, Switch to workspace 1–9,
  Switch workspace…, New workspace, Rename / Delete current workspace, Move current tab to workspace….

## Build / install
    npm install
    npm run build
Copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/zen-workspaces/`, then enable it in Community plugins.

## How it works
Stores each workspace's serialized main layout (`workspace.getLayout().main`) in the plugin's data.json,
auto-saved (debounced) on every layout change. Switching captures the current one and applies the target via `changeLayout`.
