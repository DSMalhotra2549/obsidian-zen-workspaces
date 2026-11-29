var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// main.ts
var main_exports = {};
__export(main_exports, {
  default: () => ZenWorkspaces
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");
var DEFAULT_SETTINGS = {
  hoverCard: true,
  flashName: true,
  animate: true,
  colorAsAccent: true,
  background: true,
  backgroundStrength: 10,
  duplicateWarning: true,
  perWorkspaceSidebars: true,
  trackTime: true
};
var defaultData = () => ({
  workspaces: [],
  activeId: null,
  settings: { ...DEFAULT_SETTINGS },
  essentials: [],
  mru: []
});
var BACKUP_EVERY_MS = 30 * 60 * 1e3;
var BACKUPS_KEPT = 30;
var CLOSED_KEPT = 10;
var TIME_TICK_S = 30;
var IDLE_AFTER_MS = 3 * 60 * 1e3;
var TIME_DAYS_KEPT = 90;
var PRESET_COLORS = ["#e11d48", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#0ea5e9", "#6366f1", "#a855f7", "#ec4899", "#64748b"];
var POPULAR_ICONS = [
  "home",
  "briefcase",
  "book",
  "book-open",
  "graduation-cap",
  "flask-conical",
  "brain",
  "lightbulb",
  "code",
  "terminal",
  "cpu",
  "database",
  "pen-tool",
  "palette",
  "music",
  "camera",
  "film",
  "gamepad-2",
  "heart",
  "star",
  "sparkles",
  "zap",
  "flame",
  "leaf",
  "sun",
  "moon",
  "coffee",
  "globe",
  "map",
  "plane",
  "dumbbell",
  "target",
  "rocket",
  "calendar",
  "clock",
  "inbox",
  "archive",
  "folder",
  "file-text",
  "list-todo",
  "check-square",
  "users",
  "user",
  "message-circle",
  "mail",
  "bookmark",
  "tag",
  "layers",
  "box",
  "wallet",
  "shopping-cart",
  "landmark",
  "scale",
  "microscope",
  "calculator",
  "sigma"
];
var rid = () => Math.random().toString(36).slice(2, 10);
var ZenWorkspaces = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.switching = false;
    this.stripEl = null;
    this.colorStyleEl = null;
    this.flashEl = null;
    this.hover = new HoverCard(this);
    this.recent = new RecentSwitcher(this);
    this.lastBackup = 0;
    this.dragWsId = null;
    this.draggedLeaf = null;
    this.draggedFile = null;
    /** Open tabs in the current workspace at the last layout change (to detect closed tabs). */
    this.snapshot = /* @__PURE__ */ new Map();
    /** Leaf ids moved to another workspace (not "closed"). */
    this.movedIds = /* @__PURE__ */ new Set();
    /** Suppress duplicate warnings right after switching (layout restore fires file-open). */
    this.quietUntil = 0;
    this.lastWarned = null;
    this.lastActivity = Date.now();
    this.lastTimeSave = Date.now();
    this.autoSave = (0, import_obsidian.debounce)(
      () => {
        if (this.switching) return;
        this.captureCurrent();
        this.persist();
      },
      400,
      true
    );
  }
  get cfg() {
    return this.data.settings;
  }
  async onload() {
    var _a;
    const loaded = (_a = await this.loadData()) != null ? _a : {};
    this.data = Object.assign(defaultData(), loaded);
    this.data.settings = Object.assign({ ...DEFAULT_SETTINGS }, loaded.settings);
    this.pruneTime();
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("zen-ws-status", "mod-clickable");
    this.statusEl.onclick = () => new WorkspaceSuggest(this.app, this).open();
    this.addSettingTab(new ZenSettingTab(this.app, this));
    this.app.workspace.onLayoutReady(async () => {
      var _a2, _b;
      if (!this.data.defaultAppearance) this.data.defaultAppearance = this.readAppearance();
      if (this.data.workspaces.length === 0) {
        const ws = this.makeWorkspace("Main");
        this.data.workspaces.push(ws);
        this.data.activeId = ws.id;
        this.captureCurrent();
      }
      if (!this.current() || this.current().archived) this.data.activeId = (_b = (_a2 = this.visible()[0]) == null ? void 0 : _a2.id) != null ? _b : this.data.workspaces[0].id;
      this.touchMru(this.data.activeId);
      await this.backup("startup");
      await this.persist();
      this.applyAppearance(this.current());
      this.snapshot = this.takeSnapshot();
      this.quietUntil = Date.now() + 1500;
      this.render();
      this.registerEvent(
        this.app.workspace.on("layout-change", () => {
          var _a3;
          if (!((_a3 = this.stripEl) == null ? void 0 : _a3.isConnected)) this.render();
          this.trackClosed();
          this.autoSave();
        })
      );
      this.registerEvent(this.app.workspace.on("file-open", (file) => {
        this.updateEssentialHighlight();
        this.checkDuplicate(file);
      }));
      this.registerEvent(this.app.workspace.on("quit", () => this.captureCurrent()));
      this.registerInterval(window.setInterval(() => {
        var _a3;
        if (!((_a3 = this.stripEl) == null ? void 0 : _a3.isConnected)) this.render();
      }, 2e3));
      this.registerInterval(window.setInterval(() => this.tickTime(), TIME_TICK_S * 1e3));
    });
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file.path, oldPath)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.onDelete(file.path)));
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof import_obsidian.TFile)) return;
      const has = this.data.essentials.includes(file.path);
      menu.addItem((i) => i.setTitle(has ? "Remove from essentials" : "Add to essentials").setIcon("star").onClick(() => this.toggleEssential(file.path)));
    }));
    const active = () => {
      this.lastActivity = Date.now();
    };
    for (const ev of ["keydown", "mousedown", "wheel", "mousemove"]) this.registerDomEvent(document, ev, active, { passive: true });
    this.registerDomEvent(document, "dragstart", (e) => {
      var _a2, _b, _c, _d;
      this.draggedLeaf = null;
      this.draggedFile = null;
      const target = e.target;
      const header = (_a2 = target == null ? void 0 : target.closest) == null ? void 0 : _a2.call(target, ".workspace-tab-header");
      if (header) {
        this.app.workspace.iterateRootLeaves((l) => {
          if (l.tabHeaderEl === header) this.draggedLeaf = l;
        });
      } else {
        const path = (_c = (_b = target == null ? void 0 : target.closest) == null ? void 0 : _b.call(target, "[data-path]")) == null ? void 0 : _c.getAttribute("data-path");
        const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
        if (file instanceof import_obsidian.TFile) this.draggedFile = file;
      }
      if (this.draggedLeaf || this.draggedFile) (_d = this.stripEl) == null ? void 0 : _d.addClass("is-item-drag");
    }, { capture: true });
    this.registerDomEvent(document, "dragend", () => {
      var _a2;
      this.draggedLeaf = null;
      this.draggedFile = null;
      (_a2 = this.stripEl) == null ? void 0 : _a2.removeClass("is-item-drag");
    }, { capture: true });
    this.registerCommands();
  }
  onunload() {
    var _a, _b, _c;
    if (!this.switching && this.current()) {
      this.captureCurrent();
      this.saveData(this.data);
    }
    (_a = this.stripEl) == null ? void 0 : _a.remove();
    (_b = this.colorStyleEl) == null ? void 0 : _b.remove();
    (_c = this.flashEl) == null ? void 0 : _c.remove();
    this.hover.hide(true);
    this.recent.end();
    document.body.removeClass("zen-ws-bg");
  }
  // ---------- core ----------
  current() {
    return this.data.workspaces.find((w) => w.id === this.data.activeId);
  }
  /** Non-archived workspaces, in strip order. */
  visible() {
    return this.data.workspaces.filter((w) => !w.archived);
  }
  makeWorkspace(name, icon = "") {
    return { id: rid(), name, icon, main: null, active: null };
  }
  captureCurrent() {
    var _a;
    const ws = this.current();
    if (!ws) return;
    const layout = this.app.workspace.getLayout();
    ws.main = layout.main;
    ws.active = (_a = layout.active) != null ? _a : null;
    if (this.cfg.perWorkspaceSidebars) {
      ws.sidebars = { left: sideState(this.app.workspace.leftSplit), right: sideState(this.app.workspace.rightSplit) };
    }
  }
  async persist() {
    await this.saveData(this.data);
    this.lastTimeSave = Date.now();
    if (Date.now() - this.lastBackup > BACKUP_EVERY_MS) await this.backup("auto");
  }
  /** Load a workspace's saved tabs into the main area (blank single tab if it has none yet). */
  async applyLayout(target) {
    const fresh = !target.main;
    if (fresh) {
      const blank = emptyMain();
      target.main = blank.main;
      target.active = blank.active;
    }
    const layout = this.app.workspace.getLayout();
    layout.main = target.main;
    if (target.active) layout.active = target.active;
    await this.app.workspace.changeLayout(layout);
    if (fresh) this.captureCurrent();
  }
  applySidebars(ws) {
    if (!this.cfg.perWorkspaceSidebars || !ws.sidebars) return;
    try {
      applySideState(this.app.workspace.leftSplit, ws.sidebars.left);
      applySideState(this.app.workspace.rightSplit, ws.sidebars.right);
    } catch (e) {
      console.error("Zen Workspaces: couldn't restore sidebars", e);
    }
  }
  async switchTo(id) {
    if (this.switching || id === this.data.activeId) return;
    const target = this.data.workspaces.find((w) => w.id === id);
    if (!target) return;
    const list = this.visible();
    const dir = list.indexOf(target) > list.findIndex((w) => w.id === this.data.activeId) ? 1 : -1;
    this.switching = true;
    this.autoSave.cancel();
    this.hover.hide(true);
    this.quietUntil = Date.now() + 1e3;
    try {
      this.captureCurrent();
      this.data.activeId = id;
      this.touchMru(id);
      this.render();
      this.applyAppearance(target);
      await this.applyLayout(target);
      this.applySidebars(target);
      if (this.cfg.animate) this.animateMain(dir);
      if (this.cfg.flashName) this.flash(target);
      await this.persist();
    } catch (e) {
      console.error("Zen Workspaces: switch failed", e);
      new import_obsidian.Notice("Zen Workspaces: couldn't switch workspace (see console).");
    } finally {
      this.switching = false;
      this.snapshot = this.takeSnapshot();
      this.render();
    }
  }
  /** Switch to a workspace and focus one of its tabs. */
  async jumpToTab(ws, leafId) {
    this.hover.hide(true);
    if (ws.id !== this.data.activeId) {
      selectInLayout(ws.main, leafId);
      ws.active = leafId;
      await this.switchTo(ws.id);
    }
    const leaf = this.app.workspace.getLeafById(leafId);
    if (leaf) this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }
  cycle(dir) {
    const list = this.visible();
    if (list.length < 2) return;
    const i = list.findIndex((w) => w.id === this.data.activeId);
    this.switchTo(list[(i + dir + list.length) % list.length].id);
  }
  touchMru(id) {
    this.data.mru = [id, ...this.data.mru.filter((x) => x !== id)];
  }
  /** Visible workspaces, most recently used first. */
  recentList() {
    const vis = this.visible();
    const byId = new Map(vis.map((w) => [w.id, w]));
    const out = [];
    for (const id of this.data.mru) {
      const w = byId.get(id);
      if (w) {
        out.push(w);
        byId.delete(id);
      }
    }
    return out.concat([...byId.values()]);
  }
  async createWorkspace(switchToIt = true) {
    const res = await editWorkspaceDialog(this, "New workspace", { name: "", icon: "", appearance: {} });
    if (!res) return;
    const ws = this.makeWorkspace(res.name, res.icon);
    ws.appearance = res.appearance;
    this.data.workspaces.push(ws);
    await this.persist();
    this.render();
    if (switchToIt) await this.switchTo(ws.id);
  }
  async duplicateWorkspace(src) {
    var _a, _b;
    if (src.id === this.data.activeId) this.captureCurrent();
    const res = await editWorkspaceDialog(this, "Duplicate workspace", {
      name: `${src.name} copy`,
      icon: src.icon,
      appearance: { ...(_a = src.appearance) != null ? _a : {} }
    });
    if (!res) return;
    const ws = this.makeWorkspace(res.name, res.icon);
    ws.appearance = res.appearance;
    if (src.main) {
      const { node, ids } = cloneWithNewIds(src.main);
      ws.main = node;
      ws.active = src.active ? (_b = ids.get(src.active)) != null ? _b : null : null;
    }
    if (src.sidebars) ws.sidebars = JSON.parse(JSON.stringify(src.sidebars));
    const list = this.data.workspaces;
    list.splice(list.indexOf(src) + 1, 0, ws);
    await this.persist();
    this.render();
    await this.switchTo(ws.id);
  }
  async editWorkspace(ws) {
    var _a;
    const res = await editWorkspaceDialog(this, "Edit workspace", { name: ws.name, icon: ws.icon, appearance: (_a = ws.appearance) != null ? _a : {} });
    if (!res) return;
    ws.name = res.name;
    ws.icon = res.icon;
    ws.appearance = res.appearance;
    await this.persist();
    if (ws.id === this.data.activeId) this.applyAppearance(ws);
    this.render();
  }
  /** Move away from `ws` if it's the current one. Returns false if there's nowhere to go. */
  async leave(ws) {
    if (ws.id !== this.data.activeId) return true;
    const other = this.recentList().find((w) => w.id !== ws.id);
    if (!other) return false;
    await this.switchTo(other.id);
    return true;
  }
  async deleteWorkspace(ws, ask = true) {
    if (this.data.workspaces.length < 2 || !ws.archived && this.visible().length < 2) {
      new import_obsidian.Notice("Can't delete the only workspace.");
      return false;
    }
    if (ask) {
      const n = this.tabInfo(ws).count;
      const ok = await confirmDialog(
        this.app,
        `Delete "${ws.name}"?`,
        `Its ${n} tab${n === 1 ? "" : "s"} will be closed. A backup is taken first, so you can restore it.`,
        "Delete"
      );
      if (!ok) return false;
    }
    await this.backup("before-delete");
    if (!await this.leave(ws)) return false;
    this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
    this.data.mru = this.data.mru.filter((id) => id !== ws.id);
    await this.persist();
    this.render();
    return true;
  }
  async archiveWorkspace(ws) {
    if (this.visible().length < 2) {
      new import_obsidian.Notice("Can't archive the only workspace.");
      return;
    }
    if (!await this.leave(ws)) return;
    ws.archived = true;
    await this.persist();
    this.render();
    new import_obsidian.Notice(`Archived "${ws.name}". Find it in Settings \u2192 Zen Workspaces.`);
  }
  async unarchiveWorkspace(ws) {
    ws.archived = false;
    await this.persist();
    this.render();
  }
  async moveWorkspace(ws, dir) {
    const vis = this.visible();
    const j = vis.indexOf(ws) + dir;
    if (j < 0 || j >= vis.length) return;
    const list = this.data.workspaces;
    const a = list.indexOf(ws), b = list.indexOf(vis[j]);
    [list[a], list[b]] = [list[b], list[a]];
    await this.persist();
    this.render();
  }
  /** Reorder: put workspace `id` before or after `target`. */
  async reorder(id, target, after) {
    const list = this.data.workspaces;
    const moving = list.find((w) => w.id === id);
    if (!moving || moving === target) return;
    list.splice(list.indexOf(moving), 1);
    list.splice(list.indexOf(target) + (after ? 1 : 0), 0, moving);
    await this.persist();
    this.render();
  }
  /** Add a tab (view state) to another workspace's saved layout. Returns the new leaf id. */
  addStateTo(target, state) {
    if (!target.main) {
      target.main = { id: rid(), type: "split", direction: "vertical", children: [{ id: rid(), type: "tabs", children: [] }] };
    }
    const tabs = findFirstTabs(target.main);
    if (!tabs) throw new Error("no tab group in target workspace");
    tabs.children = tabs.children.filter((c) => {
      var _a;
      return ((_a = c.state) == null ? void 0 : _a.type) !== "empty";
    });
    const leafId = rid();
    tabs.children.push({ id: leafId, type: "leaf", state });
    tabs.currentTab = tabs.children.length - 1;
    target.active = leafId;
    return leafId;
  }
  async moveLeafTo(leaf, target) {
    if (target.id === this.data.activeId) return;
    try {
      this.addStateTo(target, leaf.getViewState());
    } catch (e) {
      new import_obsidian.Notice("Couldn't find a tab group in that workspace.");
      return;
    }
    this.movedIds.add(leaf.id);
    leaf.detach();
    this.captureCurrent();
    await this.persist();
    this.render();
    new import_obsidian.Notice(`Moved tab to "${target.name}"`);
  }
  async moveActiveTabTo(target) {
    const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
    if (leaf) await this.moveLeafTo(leaf, target);
  }
  async openFileIn(file, target) {
    var _a, _b, _c;
    if (target.id === this.data.activeId) {
      await this.app.workspace.getLeaf("tab").openFile(file);
      return;
    }
    const type = (_c = (_b = (_a = this.app.viewRegistry) == null ? void 0 : _a.getTypeByExtension) == null ? void 0 : _b.call(_a, file.extension)) != null ? _c : "markdown";
    this.addStateTo(target, { type, state: { file: file.path }, title: file.basename });
    await this.persist();
    this.render();
    new import_obsidian.Notice(`Opened "${file.basename}" in "${target.name}"`);
  }
  /** Tabs of a workspace (live for the current one). */
  tabInfo(ws) {
    const main = ws.id === this.data.activeId ? this.app.workspace.getLayout().main : ws.main;
    const tabs = [];
    eachLeaf(main, (l) => {
      var _a, _b, _c;
      return tabs.push({
        id: l.id,
        title: leafTitle(l),
        file: (_b = (_a = l.state) == null ? void 0 : _a.state) == null ? void 0 : _b.file,
        pinned: !!(l.pinned || ((_c = l.state) == null ? void 0 : _c.pinned))
      });
    });
    return { count: tabs.length, tabs };
  }
  async closeUnpinned() {
    const leaves = [];
    this.app.workspace.iterateRootLeaves((l) => {
      if (!l.pinned) leaves.push(l);
    });
    for (const l of leaves) l.detach();
  }
  // ---------- recently closed ----------
  takeSnapshot() {
    const m = /* @__PURE__ */ new Map();
    this.app.workspace.iterateRootLeaves((l) => {
      const state = l.getViewState();
      if (state.type === "empty") return;
      m.set(l.id, { state, title: l.getDisplayText() });
    });
    return m;
  }
  trackClosed() {
    var _a, _b, _c;
    if (this.switching) return;
    const ws = this.current();
    const now = this.takeSnapshot();
    if (ws) {
      for (const [id, v] of this.snapshot) {
        if (now.has(id)) continue;
        if (this.movedIds.has(id)) {
          this.movedIds.delete(id);
          continue;
        }
        const file = (_b = (_a = v.state) == null ? void 0 : _a.state) == null ? void 0 : _b.file;
        ws.closed = [
          { state: v.state, title: v.title, at: Date.now() },
          ...((_c = ws.closed) != null ? _c : []).filter((c) => {
            var _a2, _b2;
            return !file || ((_b2 = (_a2 = c.state) == null ? void 0 : _a2.state) == null ? void 0 : _b2.file) !== file;
          })
        ].slice(0, CLOSED_KEPT);
      }
    }
    this.snapshot = now;
  }
  /** Closed tabs whose files still exist. */
  closedTabs(ws) {
    var _a;
    return ((_a = ws.closed) != null ? _a : []).filter((c) => {
      var _a2, _b;
      const f = (_b = (_a2 = c.state) == null ? void 0 : _a2.state) == null ? void 0 : _b.file;
      return !f || this.app.vault.getAbstractFileByPath(f);
    });
  }
  async reopenClosed(ws, entry) {
    var _a;
    this.hover.hide(true);
    ws.closed = ((_a = ws.closed) != null ? _a : []).filter((c) => c !== entry);
    if (ws.id === this.data.activeId) {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState(entry.state);
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    } else {
      const id = this.addStateTo(ws, entry.state);
      await this.persist();
      await this.jumpToTab(ws, id);
    }
  }
  // ---------- renames / deletes ----------
  onRename(newPath, oldPath) {
    var _a, _b, _c;
    const fix = (p) => !p ? p : p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : p;
    let changed = false;
    const fixLeaf = (l) => {
      var _a2, _b2;
      const f = (_b2 = (_a2 = l == null ? void 0 : l.state) == null ? void 0 : _a2.state) == null ? void 0 : _b2.file;
      const nf = fix(f);
      if (nf === f) return;
      l.state.state.file = nf;
      if (l.state.title) l.state.title = basename(nf);
      changed = true;
    };
    for (const ws of this.data.workspaces) {
      if (ws.id !== this.data.activeId) eachLeaf(ws.main, fixLeaf);
      for (const c of (_a = ws.closed) != null ? _a : []) {
        const f = (_c = (_b = c.state) == null ? void 0 : _b.state) == null ? void 0 : _c.file;
        const nf = fix(f);
        if (nf !== f) {
          c.state.state.file = nf;
          c.title = basename(nf);
          changed = true;
        }
      }
    }
    const ess = this.data.essentials.map((p) => fix(p));
    if (ess.some((p, i) => p !== this.data.essentials[i])) {
      this.data.essentials = ess;
      changed = true;
    }
    if (changed) {
      this.persist();
      this.render();
    }
  }
  onDelete(path) {
    const gone = (p) => !!p && (p === path || p.startsWith(path + "/"));
    let changed = false;
    for (const ws of this.data.workspaces) {
      if (ws.id !== this.data.activeId && removeLeaves(ws, (l) => {
        var _a, _b;
        return gone((_b = (_a = l.state) == null ? void 0 : _a.state) == null ? void 0 : _b.file);
      })) changed = true;
    }
    const ess = this.data.essentials.filter((p) => !gone(p));
    if (ess.length !== this.data.essentials.length) {
      this.data.essentials = ess;
      changed = true;
    }
    if (changed) {
      this.persist();
      this.render();
    }
  }
  // ---------- duplicate warning ----------
  checkDuplicate(file) {
    if (!this.cfg.duplicateWarning || !file || this.switching || Date.now() < this.quietUntil) return;
    if (this.data.essentials.includes(file.path)) return;
    if (this.lastWarned === file.path) return;
    const hits = [];
    for (const ws of this.visible()) {
      if (ws.id === this.data.activeId) continue;
      const t = this.tabInfo(ws).tabs.find((t2) => t2.file === file.path);
      if (t) hits.push({ ws, id: t.id });
    }
    if (!hits.length) {
      this.lastWarned = null;
      return;
    }
    this.lastWarned = file.path;
    const names = hits.map((h) => `"${h.ws.name}"`).join(", ");
    const notice = new import_obsidian.Notice(createFragment((f) => {
      f.createDiv({ text: `"${file.basename}" is also open in ${names}.` });
      const row = f.createDiv({ cls: "zen-ws-notice-actions" });
      const go = row.createEl("button", { text: `Go to ${hits[0].ws.name}` });
      go.onclick = async (e) => {
        var _a, _b;
        e.stopPropagation();
        notice.hide();
        const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
        if (leaf && ((_b = (_a = leaf.view) == null ? void 0 : _a.file) == null ? void 0 : _b.path) === file.path) {
          this.movedIds.add(leaf.id);
          leaf.detach();
        }
        await this.jumpToTab(hits[0].ws, hits[0].id);
      };
      const keep = row.createEl("button", { text: "Keep both" });
      keep.onclick = (e) => {
        e.stopPropagation();
        notice.hide();
      };
    }), 8e3);
  }
  // ---------- essentials ----------
  async toggleEssential(path) {
    const ess = this.data.essentials;
    this.data.essentials = ess.includes(path) ? ess.filter((p) => p !== path) : [...ess, path];
    await this.persist();
    this.render();
  }
  async moveEssential(path, dir) {
    const ess = this.data.essentials;
    const i = ess.indexOf(path), j = i + dir;
    if (i < 0 || j < 0 || j >= ess.length) return;
    [ess[i], ess[j]] = [ess[j], ess[i]];
    await this.persist();
    this.render();
  }
  async openEssential(path) {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof import_obsidian.TFile)) {
      new import_obsidian.Notice("That essential no longer exists.");
      return;
    }
    let existing = null;
    this.app.workspace.iterateRootLeaves((l) => {
      var _a;
      if (!existing && ((_a = l.getViewState().state) == null ? void 0 : _a.file) === path) existing = l;
    });
    if (existing) this.app.workspace.setActiveLeaf(existing, { focus: true });
    else await this.app.workspace.getLeaf("tab").openFile(file);
  }
  updateEssentialHighlight() {
    var _a, _b;
    const path = (_a = this.app.workspace.getActiveFile()) == null ? void 0 : _a.path;
    (_b = this.stripEl) == null ? void 0 : _b.querySelectorAll(".zen-ws-essential").forEach((el) => el.toggleClass("is-active", el.dataset.path === path));
  }
  // ---------- time tracking ----------
  tickTime() {
    var _a, _b;
    if (!this.cfg.trackTime || this.switching) return;
    if (!document.hasFocus() || Date.now() - this.lastActivity > IDLE_AFTER_MS) return;
    const ws = this.current();
    if (!ws) return;
    const k = dayKey(/* @__PURE__ */ new Date());
    (_a = ws.time) != null ? _a : ws.time = {};
    ws.time[k] = ((_b = ws.time[k]) != null ? _b : 0) + TIME_TICK_S;
    if (Date.now() - this.lastTimeSave > 5 * 60 * 1e3) this.persist();
  }
  pruneTime() {
    var _a;
    const cutoff = dayKey(new Date(Date.now() - TIME_DAYS_KEPT * 864e5));
    for (const ws of this.data.workspaces) {
      for (const k of Object.keys((_a = ws.time) != null ? _a : {})) if (k < cutoff) delete ws.time[k];
    }
  }
  timeStats(ws) {
    var _a, _b, _c;
    const t = (_a = ws.time) != null ? _a : {};
    const today = (_b = t[dayKey(/* @__PURE__ */ new Date())]) != null ? _b : 0;
    let week = 0;
    for (let i = 0; i < 7; i++) week += (_c = t[dayKey(new Date(Date.now() - i * 864e5))]) != null ? _c : 0;
    return { today, week };
  }
  /** "5 tabs · 25m today · 2h 14m this week" */
  summary(ws, count = this.tabInfo(ws).count) {
    const parts = [`${count} tab${count === 1 ? "" : "s"}`];
    if (this.cfg.trackTime) {
      const { today, week } = this.timeStats(ws);
      if (today >= 60) parts.push(`${fmtDur(today)} today`);
      if (week >= 60) parts.push(`${fmtDur(week)} this week`);
    }
    return parts.join(" \xB7 ");
  }
  // ---------- appearance ----------
  readAppearance() {
    var _a, _b, _c;
    const a = this.app;
    return { theme: (_b = (_a = a.customCss) == null ? void 0 : _a.theme) != null ? _b : "", mode: (_c = a.vault.getConfig("theme")) != null ? _c : "obsidian" };
  }
  installedThemes() {
    var _a, _b;
    const themes = (_b = (_a = this.app.customCss) == null ? void 0 : _a.themes) != null ? _b : {};
    return Object.keys(themes).sort((x, y) => x.localeCompare(y));
  }
  /** Apply a workspace's theme / light-dark mode / color, falling back to the defaults. */
  applyAppearance(ws) {
    var _a, _b, _c, _d, _e, _f, _g, _h;
    const a = this.app;
    const def = (_a = this.data.defaultAppearance) != null ? _a : this.readAppearance();
    const theme = (_c = (_b = ws.appearance) == null ? void 0 : _b.theme) != null ? _c : def.theme;
    const mode = (_e = (_d = ws.appearance) == null ? void 0 : _d.mode) != null ? _e : def.mode;
    const cur = this.readAppearance();
    try {
      if (theme !== cur.theme && ((_f = a.customCss) == null ? void 0 : _f.setTheme)) a.customCss.setTheme(theme);
      if (mode !== cur.mode) {
        if (typeof a.changeTheme === "function") a.changeTheme(mode);
        else if (typeof a.setTheme === "function") a.setTheme(mode);
        else {
          a.vault.setConfig("theme", mode);
          (_g = a.updateTheme) == null ? void 0 : _g.call(a);
        }
      }
    } catch (e) {
      console.error("Zen Workspaces: couldn't apply theme", e);
    }
    this.applyColor((_h = ws.appearance) == null ? void 0 : _h.accent);
  }
  applyColor(hex) {
    var _a;
    const hsl = hex ? hexToHsl(hex) : null;
    document.body.toggleClass("zen-ws-bg", !!hsl && this.cfg.background);
    if (!hsl) {
      (_a = this.colorStyleEl) == null ? void 0 : _a.remove();
      this.colorStyleEl = null;
      return;
    }
    if (!this.colorStyleEl) this.colorStyleEl = document.head.createEl("style", { attr: { id: "zen-ws-color" } });
    const [h, s, l] = hsl;
    let css = `body { --zen-ws-color: ${hex}; --zen-ws-bg-strength: ${this.cfg.backgroundStrength}%; }`;
    if (this.cfg.colorAsAccent) {
      css += ` body { --accent-h: ${h} !important; --accent-s: ${s}% !important; --accent-l: ${l}% !important; }`;
    }
    this.colorStyleEl.textContent = css;
  }
  /** Re-apply everything after a settings change. */
  refresh() {
    var _a, _b;
    const ws = this.current();
    if (ws) this.applyColor((_a = ws.appearance) == null ? void 0 : _a.accent);
    (_b = this.stripEl) == null ? void 0 : _b.remove();
    this.stripEl = null;
    this.render();
  }
  // ---------- switch effects ----------
  animateMain(dir) {
    var _a;
    const el = (_a = this.app.workspace.rootSplit) == null ? void 0 : _a.containerEl;
    if (!el) return;
    el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev");
    void el.offsetWidth;
    el.addClass(dir > 0 ? "zen-ws-enter-next" : "zen-ws-enter-prev");
    window.setTimeout(() => el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev"), 300);
  }
  flash(ws) {
    var _a, _b, _c, _d;
    (_a = this.flashEl) == null ? void 0 : _a.remove();
    const root = (_b = this.app.workspace.rootSplit) == null ? void 0 : _b.containerEl;
    const r = (_c = root == null ? void 0 : root.getBoundingClientRect()) != null ? _c : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const el = document.body.createDiv({ cls: "zen-ws-flash" });
    el.style.left = `${r.left + r.width / 2}px`;
    el.style.top = `${r.top + r.height * 0.42}px`;
    if ((_d = ws.appearance) == null ? void 0 : _d.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
    renderIcon(el.createDiv({ cls: "zen-ws-flash-icon" }), ws);
    el.createDiv({ cls: "zen-ws-flash-name", text: ws.name });
    this.flashEl = el;
    window.setTimeout(() => {
      el.remove();
      if (this.flashEl === el) this.flashEl = null;
    }, 1e3);
  }
  // ---------- backups ----------
  backupDir() {
    return `${this.manifest.dir}/backups`;
  }
  /** Write a timestamped snapshot of all workspaces; keeps the newest BACKUPS_KEPT. Never throws. */
  async backup(reason) {
    try {
      const ad = this.app.vault.adapter;
      const dir = this.backupDir();
      if (!await ad.exists(dir)) await ad.mkdir(dir);
      await ad.write(`${dir}/${timestamp()}_${reason}.json`, JSON.stringify(this.data, null, 1));
      this.lastBackup = Date.now();
      const old = (await this.listBackups()).slice(BACKUPS_KEPT);
      for (const f of old) await ad.remove(f);
    } catch (e) {
      console.error("Zen Workspaces: backup failed", e);
    }
  }
  /** Backup file paths, newest first. */
  async listBackups() {
    const ad = this.app.vault.adapter;
    const dir = this.backupDir();
    if (!await ad.exists(dir)) return [];
    const { files } = await ad.list(dir);
    return files.filter((f) => f.endsWith(".json")).sort().reverse();
  }
  async restoreBackup(path) {
    var _a, _b;
    let parsed;
    try {
      parsed = JSON.parse(await this.app.vault.adapter.read(path));
      if (!Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) throw new Error("no workspaces in file");
    } catch (e) {
      console.error("Zen Workspaces: bad backup", e);
      new import_obsidian.Notice("That backup couldn't be read.");
      return;
    }
    this.captureCurrent();
    await this.backup("before-restore");
    this.switching = true;
    this.autoSave.cancel();
    this.quietUntil = Date.now() + 1500;
    try {
      this.data = Object.assign(defaultData(), parsed, { settings: this.data.settings });
      if (!this.current() || this.current().archived) this.data.activeId = (_b = (_a = this.visible()[0]) == null ? void 0 : _a.id) != null ? _b : this.data.workspaces[0].id;
      const ws = this.current();
      this.applyAppearance(ws);
      await this.applyLayout(ws);
      this.applySidebars(ws);
      await this.saveData(this.data);
      new import_obsidian.Notice(`Restored ${this.data.workspaces.length} workspace(s) from backup.`);
    } catch (e) {
      console.error("Zen Workspaces: restore failed", e);
      new import_obsidian.Notice("Restore failed (see console). Your previous state was backed up first.");
    } finally {
      this.switching = false;
      this.snapshot = this.takeSnapshot();
      this.render();
    }
  }
  // ---------- strip UI ----------
  render() {
    const ws = this.current();
    this.statusEl.setText(ws ? `\u25C6 ${ws.name}` : "");
    this.renderStrip();
  }
  stripHost() {
    var _a, _b, _c, _d;
    const ribbonOn = ((_b = (_a = this.app.vault).getConfig) == null ? void 0 : _b.call(_a, "showRibbon")) !== false;
    if (ribbonOn) {
      const rib = (_c = this.app.workspace.leftRibbon) == null ? void 0 : _c.containerEl;
      if (rib) return { host: rib, vertical: true };
    }
    const side = (_d = this.app.workspace.leftSplit) == null ? void 0 : _d.containerEl;
    return side ? { host: side, vertical: false } : null;
  }
  renderStrip() {
    var _a;
    const where = this.stripHost();
    if (!where) return;
    const { host, vertical } = where;
    if (!this.stripEl || this.stripEl.parentElement !== host) {
      (_a = this.stripEl) == null ? void 0 : _a.remove();
      const strip2 = createDiv({ cls: ["zen-ws-strip", vertical ? "mod-vertical" : "mod-horizontal"] });
      const actions = vertical ? host.querySelector(":scope > .side-dock-actions") : null;
      if (actions) actions.insertAdjacentElement("afterend", strip2);
      else host.appendChild(strip2);
      strip2.addEventListener(
        "wheel",
        (e) => {
          if (e.target.closest(".zen-ws-essentials")) return;
          e.preventDefault();
          if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
          this.cycle((e.deltaY || e.deltaX) > 0 ? 1 : -1);
        },
        { passive: false }
      );
      this.stripEl = strip2;
    }
    const strip = this.stripEl;
    strip.empty();
    this.renderEssentials(strip, vertical);
    for (const ws of this.visible()) this.renderButton(strip, ws, vertical);
    const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add" });
    add.setAttr("aria-label", "New workspace");
    (0, import_obsidian.setIcon)(add, "plus");
    add.onclick = () => this.createWorkspace();
  }
  renderEssentials(strip, vertical) {
    var _a;
    const box = strip.createDiv({ cls: "zen-ws-essentials" });
    if (this.data.essentials.length === 0) box.addClass("is-empty");
    const hint = box.createDiv({ cls: "zen-ws-essentials-hint", attr: { "aria-label": "Drop here to add to essentials" } });
    (0, import_obsidian.setIcon)(hint, "star");
    const activePath = (_a = this.app.workspace.getActiveFile()) == null ? void 0 : _a.path;
    for (const path of this.data.essentials) {
      const name = basename(path);
      const el = box.createDiv({ cls: "zen-ws-essential", attr: { "aria-label": name, "data-tooltip-position": vertical ? "right" : "top" } });
      el.dataset.path = path;
      if (path === activePath) el.addClass("is-active");
      el.setText(initials(name));
      el.onclick = () => this.openEssential(path);
      el.oncontextmenu = (e) => {
        const menu = new import_obsidian.Menu();
        menu.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => this.moveEssential(path, -1)));
        menu.addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => this.moveEssential(path, 1)));
        menu.addSeparator();
        menu.addItem((i) => i.setTitle("Remove from essentials").setIcon("x").onClick(() => this.toggleEssential(path)));
        menu.showAtMouseEvent(e);
      };
    }
    box.addEventListener("dragover", (e) => {
      if (!this.draggedLeaf && !this.draggedFile) return;
      e.preventDefault();
      e.stopPropagation();
      setDropEffect(e);
      box.addClass("drop-into");
    });
    box.addEventListener("dragleave", () => box.removeClass("drop-into"));
    box.addEventListener("drop", (e) => {
      var _a2, _b, _c, _d;
      const path = (_d = (_a2 = this.draggedFile) == null ? void 0 : _a2.path) != null ? _d : (_c = (_b = this.draggedLeaf) == null ? void 0 : _b.getViewState().state) == null ? void 0 : _c.file;
      if (!path) return;
      e.preventDefault();
      e.stopPropagation();
      box.removeClass("drop-into");
      if (!this.data.essentials.includes(path)) this.toggleEssential(path);
    });
    strip.createDiv({ cls: "zen-ws-divider" });
  }
  renderButton(strip, ws, vertical) {
    var _a;
    const btn = strip.createDiv({ cls: "zen-ws-btn" });
    if (ws.id === this.data.activeId) btn.addClass("is-active");
    if ((_a = ws.appearance) == null ? void 0 : _a.accent) {
      btn.addClass("has-color");
      btn.style.setProperty("--ws-color", ws.appearance.accent);
    }
    if (!this.cfg.hoverCard) btn.setAttr("aria-label", ws.name);
    renderIcon(btn.createDiv({ cls: "zen-ws-btn-icon" }), ws);
    btn.onclick = () => this.switchTo(ws.id);
    btn.oncontextmenu = (e) => {
      this.hover.hide(true);
      const menu = new import_obsidian.Menu();
      menu.addItem((i) => i.setTitle("Edit workspace\u2026").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
      menu.addItem((i) => i.setTitle("Duplicate\u2026").setIcon("copy").onClick(() => this.duplicateWorkspace(ws)));
      menu.addItem((i) => i.setTitle(vertical ? "Move up" : "Move left").setIcon(vertical ? "arrow-up" : "arrow-left").onClick(() => this.moveWorkspace(ws, -1)));
      menu.addItem((i) => i.setTitle(vertical ? "Move down" : "Move right").setIcon(vertical ? "arrow-down" : "arrow-right").onClick(() => this.moveWorkspace(ws, 1)));
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Archive").setIcon("archive").onClick(() => this.archiveWorkspace(ws)));
      menu.addItem((i) => i.setTitle("Delete workspace").setIcon("trash").onClick(() => this.deleteWorkspace(ws)));
      menu.showAtMouseEvent(e);
    };
    if (this.cfg.hoverCard) {
      btn.addEventListener("mouseenter", () => this.hover.show(btn, ws, vertical));
      btn.addEventListener("mouseleave", () => this.hover.scheduleHide());
    }
    btn.draggable = true;
    btn.addEventListener("dragstart", (e) => {
      var _a2;
      this.dragWsId = ws.id;
      this.hover.hide(true);
      (_a2 = e.dataTransfer) == null ? void 0 : _a2.setData("text/plain", ws.name);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      btn.addClass("is-dragging");
    });
    btn.addEventListener("dragend", () => {
      this.dragWsId = null;
      strip.querySelectorAll(".zen-ws-btn").forEach((b) => b.removeClass("is-dragging", "drop-before", "drop-after", "drop-into"));
    });
    const clear = () => btn.removeClass("drop-before", "drop-after", "drop-into");
    btn.addEventListener("dragover", (e) => {
      const kind = this.dragKind();
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      setDropEffect(e);
      clear();
      if (kind === "reorder") {
        if (this.dragWsId === ws.id) return;
        btn.addClass(this.dropAfter(e, btn, vertical) ? "drop-after" : "drop-before");
      } else if (ws.id !== this.data.activeId || kind === "file") {
        btn.addClass("drop-into");
      }
    });
    btn.addEventListener("dragleave", clear);
    btn.addEventListener("drop", (e) => {
      var _a2, _b, _c;
      const kind = this.dragKind();
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      clear();
      if (kind === "reorder" && this.dragWsId) this.reorder(this.dragWsId, ws, this.dropAfter(e, btn, vertical));
      else if (kind === "tab" && this.draggedLeaf) this.moveLeafTo(this.draggedLeaf, ws);
      else if (kind === "file") {
        const file = (_c = this.draggedFile) != null ? _c : (_b = (_a2 = this.app.dragManager) == null ? void 0 : _a2.draggable) == null ? void 0 : _b.file;
        if (file instanceof import_obsidian.TFile) this.openFileIn(file, ws);
      }
      this.dragWsId = null;
      this.draggedLeaf = null;
      this.draggedFile = null;
    });
  }
  dragKind() {
    var _a;
    if (this.dragWsId) return "reorder";
    if (this.draggedLeaf) return "tab";
    if (this.draggedFile) return "file";
    const d = (_a = this.app.dragManager) == null ? void 0 : _a.draggable;
    if ((d == null ? void 0 : d.type) === "file" && d.file instanceof import_obsidian.TFile) return "file";
    return null;
  }
  dropAfter(e, el, vertical) {
    const r = el.getBoundingClientRect();
    return vertical ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
  }
  // ---------- commands ----------
  registerCommands() {
    this.addCommand({ id: "switch", name: "Switch workspace / find open tab\u2026", callback: () => new WorkspaceSuggest(this.app, this).open() });
    this.addCommand({ id: "next", name: "Next workspace", callback: () => this.cycle(1) });
    this.addCommand({ id: "previous", name: "Previous workspace", callback: () => this.cycle(-1) });
    this.addCommand({ id: "recent", name: "Switch to last-used workspace (hold modifier for list)", callback: () => this.recent.trigger() });
    this.addCommand({ id: "new", name: "New workspace", callback: () => this.createWorkspace() });
    this.addCommand({
      id: "duplicate",
      name: "Duplicate current workspace (new workspace from current tabs)",
      callback: () => {
        const ws = this.current();
        if (ws) this.duplicateWorkspace(ws);
      }
    });
    this.addCommand({
      id: "edit",
      name: "Edit current workspace (name / icon / color / theme)",
      callback: () => {
        const ws = this.current();
        if (ws) this.editWorkspace(ws);
      }
    });
    this.addCommand({
      id: "archive",
      name: "Archive current workspace",
      callback: () => {
        const ws = this.current();
        if (ws) this.archiveWorkspace(ws);
      }
    });
    this.addCommand({
      id: "delete",
      name: "Delete current workspace",
      callback: () => {
        const ws = this.current();
        if (ws) this.deleteWorkspace(ws);
      }
    });
    this.addCommand({
      id: "move-tab",
      name: "Move current tab to workspace\u2026",
      callback: () => new WorkspaceSuggest(this.app, this, (ws) => this.moveActiveTabTo(ws)).open()
    });
    this.addCommand({
      id: "reopen-closed",
      name: "Reopen recently closed tab in this workspace\u2026",
      callback: () => {
        const ws = this.current();
        const list = ws ? this.closedTabs(ws) : [];
        if (!ws || list.length === 0) {
          new import_obsidian.Notice("No recently closed tabs in this workspace.");
          return;
        }
        new ClosedSuggest(this.app, list, (c) => this.reopenClosed(ws, c)).open();
      }
    });
    this.addCommand({ id: "close-unpinned", name: "Close all unpinned tabs in this workspace", callback: () => this.closeUnpinned() });
    this.addCommand({
      id: "toggle-essential",
      name: "Add / remove current note from essentials",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f) return false;
        if (!checking) this.toggleEssential(f.path);
        return true;
      }
    });
    this.addCommand({
      id: "backup-now",
      name: "Back up workspaces now",
      callback: async () => {
        this.captureCurrent();
        await this.backup("manual");
        new import_obsidian.Notice("Workspaces backed up.");
      }
    });
    this.addCommand({
      id: "restore",
      name: "Restore workspaces from backup\u2026",
      callback: async () => {
        const files = await this.listBackups();
        if (files.length === 0) {
          new import_obsidian.Notice("No backups yet.");
          return;
        }
        new BackupSuggest(this.app, files, (f) => this.restoreBackup(f)).open();
      }
    });
    this.addCommand({
      id: "set-default-theme",
      name: "Use current Obsidian theme as the default for workspaces",
      callback: () => this.setDefaultThemeFromCurrent()
    });
    for (let n = 1; n <= 9; n++) {
      this.addCommand({
        id: `switch-${n}`,
        name: `Switch to workspace ${n}`,
        callback: () => {
          const ws = this.visible()[n - 1];
          if (ws) this.switchTo(ws.id);
        }
      });
    }
  }
  async setDefaultThemeFromCurrent() {
    this.data.defaultAppearance = this.readAppearance();
    await this.persist();
    new import_obsidian.Notice(`Default theme set to "${this.data.defaultAppearance.theme || "Obsidian default"}".`);
  }
};
var HoverCard = class {
  constructor(plugin) {
    this.plugin = plugin;
    this.el = null;
    this.hideTimer = 0;
  }
  show(anchor, ws, vertical) {
    this.hide(true);
    this.open(anchor, ws, vertical);
  }
  /** Hide after a short grace period, so the mouse can travel from the icon into the card. */
  scheduleHide() {
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(true), 140);
  }
  hide(now = false) {
    var _a;
    if (!now) return this.scheduleHide();
    window.clearTimeout(this.hideTimer);
    (_a = this.el) == null ? void 0 : _a.remove();
    this.el = null;
  }
  open(anchor, ws, vertical) {
    var _a;
    if (!anchor.isConnected) return;
    const p = this.plugin;
    const { count, tabs } = p.tabInfo(ws);
    const isCurrent = ws.id === p.data.activeId;
    const el = document.body.createDiv({ cls: "zen-ws-hover" });
    if ((_a = ws.appearance) == null ? void 0 : _a.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
    el.addEventListener("mouseenter", () => window.clearTimeout(this.hideTimer));
    el.addEventListener("mouseleave", () => this.scheduleHide());
    const head = el.createDiv({ cls: "zen-ws-hover-head" });
    renderIcon(head.createDiv({ cls: "zen-ws-chip" }), ws);
    const text = head.createDiv();
    text.createDiv({ cls: "zen-ws-hover-name", text: ws.name + (isCurrent ? "  \xB7  current" : "") });
    text.createDiv({ cls: "zen-ws-hover-meta", text: p.summary(ws, count) });
    const body = el.createDiv({ cls: "zen-ws-hover-body" });
    if (tabs.length) {
      const ul = body.createEl("ul", { cls: "zen-ws-hover-tabs" });
      for (const t of tabs) {
        const li = ul.createEl("li", { cls: "zen-ws-hover-tab" });
        if (t.pinned) (0, import_obsidian.setIcon)(li.createSpan({ cls: "zen-ws-hover-pin" }), "pin");
        li.createSpan({ text: t.title });
        li.onclick = () => p.jumpToTab(ws, t.id);
      }
    }
    const closed = p.closedTabs(ws).slice(0, 5);
    if (closed.length) {
      body.createDiv({ cls: "zen-ws-hover-section", text: "Recently closed" });
      const ul = body.createEl("ul", { cls: "zen-ws-hover-tabs mod-closed" });
      for (const c of closed) {
        const li = ul.createEl("li", { cls: "zen-ws-hover-tab" });
        (0, import_obsidian.setIcon)(li.createSpan({ cls: "zen-ws-hover-pin" }), "rotate-ccw");
        li.createSpan({ text: c.title });
        li.onclick = () => p.reopenClosed(ws, c);
      }
    }
    const r = anchor.getBoundingClientRect();
    if (vertical) {
      el.style.left = `${r.right + 8}px`;
      el.style.top = `${Math.max(8, Math.min(r.top - 8, window.innerHeight - el.offsetHeight - 8))}px`;
    } else {
      el.style.left = `${Math.max(8, r.left)}px`;
      el.style.top = `${Math.max(8, r.top - el.offsetHeight - 8)}px`;
    }
    this.el = el;
  }
};
var RecentSwitcher = class {
  constructor(plugin) {
    this.plugin = plugin;
    this.active = false;
    this.idx = 0;
    this.list = [];
    this.el = null;
    this.showTimer = 0;
    this.onKeyUp = (e) => {
      if (!e.ctrlKey && !e.altKey && !e.metaKey) this.commit();
    };
    this.onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.end();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this.move(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        this.move(-1);
      }
    };
    this.onBlur = () => this.end();
  }
  trigger() {
    if (this.active) {
      this.move(1);
      return;
    }
    this.list = this.plugin.recentList();
    if (this.list.length < 2) return;
    this.active = true;
    this.idx = 1;
    window.addEventListener("keyup", this.onKeyUp, true);
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("blur", this.onBlur);
    this.showTimer = window.setTimeout(() => this.render(), 180);
  }
  move(d) {
    const n = this.list.length;
    this.idx = (this.idx + d + n) % n;
    this.render();
  }
  commit() {
    const ws = this.list[this.idx];
    this.end();
    if (ws) this.plugin.switchTo(ws.id);
  }
  end() {
    var _a;
    if (!this.active) return;
    this.active = false;
    window.clearTimeout(this.showTimer);
    window.removeEventListener("keyup", this.onKeyUp, true);
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("blur", this.onBlur);
    (_a = this.el) == null ? void 0 : _a.remove();
    this.el = null;
  }
  render() {
    if (!this.active) return;
    window.clearTimeout(this.showTimer);
    if (!this.el) this.el = document.body.createDiv({ cls: "zen-ws-recent" });
    const el = this.el;
    el.empty();
    el.createDiv({ cls: "zen-ws-recent-title", text: "Recent workspaces" });
    this.list.forEach((ws, i) => {
      var _a;
      const row = el.createDiv({ cls: "zen-ws-recent-row" });
      if (i === this.idx) row.addClass("is-selected");
      if ((_a = ws.appearance) == null ? void 0 : _a.accent) row.style.setProperty("--ws-color", ws.appearance.accent);
      renderIcon(row.createDiv({ cls: "zen-ws-chip" }), ws);
      row.createDiv({ cls: "zen-ws-recent-name", text: ws.name });
      if (i === 0) row.createDiv({ cls: "zen-ws-recent-meta", text: "current" });
    });
  }
};
function emptyMain() {
  const leafId = rid();
  return {
    main: { id: rid(), type: "split", direction: "vertical", children: [{ id: rid(), type: "tabs", children: [blankLeaf(leafId)] }] },
    active: leafId
  };
}
function blankLeaf(id = rid()) {
  return { id, type: "leaf", state: { type: "empty", state: {} } };
}
function findFirstTabs(node) {
  var _a;
  if (!node) return null;
  if (node.type === "tabs") return node;
  for (const c of (_a = node.children) != null ? _a : []) {
    const f = findFirstTabs(c);
    if (f) return f;
  }
  return null;
}
function eachLeaf(node, cb) {
  var _a;
  if (!node) return;
  if (node.type === "leaf") {
    cb(node);
    return;
  }
  for (const c of (_a = node.children) != null ? _a : []) eachLeaf(c, cb);
}
function selectInLayout(node, leafId) {
  var _a, _b;
  if (!node) return;
  if (node.type === "tabs") {
    const i = ((_a = node.children) != null ? _a : []).findIndex((c) => c.id === leafId);
    if (i >= 0) node.currentTab = i;
  }
  for (const c of (_b = node.children) != null ? _b : []) selectInLayout(c, leafId);
}
function removeLeaves(ws, pred) {
  let removed = false;
  const walk = (n) => {
    var _a, _b;
    if (!n) return;
    if (n.type === "tabs") {
      const before = n.children.length;
      n.children = n.children.filter((c) => !(c.type === "leaf" && pred(c)));
      if (n.children.length !== before) {
        removed = true;
        if (n.children.length === 0) n.children.push(blankLeaf());
        n.currentTab = Math.min((_a = n.currentTab) != null ? _a : 0, n.children.length - 1);
      }
      return;
    }
    for (const c of (_b = n.children) != null ? _b : []) walk(c);
  };
  walk(ws.main);
  if (removed) {
    let found = false;
    let first = null;
    eachLeaf(ws.main, (l) => {
      first != null ? first : first = l.id;
      if (l.id === ws.active) found = true;
    });
    if (!found) ws.active = first;
  }
  return removed;
}
function cloneWithNewIds(node) {
  const ids = /* @__PURE__ */ new Map();
  const copy = JSON.parse(JSON.stringify(node));
  const walk = (n) => {
    var _a;
    if (!n || typeof n !== "object") return;
    if (typeof n.id === "string" && n.type) {
      const nid = rid();
      ids.set(n.id, nid);
      n.id = nid;
    }
    for (const c of (_a = n.children) != null ? _a : []) walk(c);
  };
  walk(copy);
  return { node: copy, ids };
}
function sideState(split) {
  var _a;
  if (!split) return void 0;
  const groups = ((_a = split.children) != null ? _a : []).filter((g) => Array.isArray(g.children));
  return {
    collapsed: !!split.collapsed,
    size: typeof split.size === "number" ? split.size : void 0,
    active: groups.map((g) => {
      var _a2, _b, _c, _d, _e;
      return (_e = (_d = (_c = (_b = (_a2 = g.children) == null ? void 0 : _a2[g.currentTab]) == null ? void 0 : _b.view) == null ? void 0 : _c.getViewType) == null ? void 0 : _d.call(_c)) != null ? _e : null;
    })
  };
}
function applySideState(split, st) {
  var _a, _b, _c, _d;
  if (!split || !st) return;
  const groups = ((_a = split.children) != null ? _a : []).filter((g) => Array.isArray(g.children));
  st.active.forEach((type, i) => {
    const g = groups[i];
    if (!g || !type) return;
    const idx = g.children.findIndex((l) => {
      var _a2, _b2;
      return ((_b2 = (_a2 = l.view) == null ? void 0 : _a2.getViewType) == null ? void 0 : _b2.call(_a2)) === type;
    });
    if (idx < 0 || idx === g.currentTab) return;
    if (typeof g.selectTab === "function") g.selectTab(g.children[idx]);
    else if (typeof g.selectTabIndex === "function") g.selectTabIndex(idx);
  });
  if (st.size && typeof split.setSize === "function" && Math.abs(((_b = split.size) != null ? _b : 0) - st.size) > 1) split.setSize(st.size);
  if (st.collapsed !== !!split.collapsed) st.collapsed ? (_c = split.collapse) == null ? void 0 : _c.call(split) : (_d = split.expand) == null ? void 0 : _d.call(split);
}
function setDropEffect(e) {
  if (!e.dataTransfer) return;
  const allowed = e.dataTransfer.effectAllowed.toLowerCase();
  e.dataTransfer.dropEffect = /move|all|uninitialized/.test(allowed) ? "move" : allowed.includes("copy") ? "copy" : "link";
}
function leafTitle(leaf) {
  var _a, _b, _c;
  const s = (_a = leaf.state) != null ? _a : {};
  if (s.title) return s.title;
  const file = (_b = s.state) == null ? void 0 : _b.file;
  if (file) return basename(file);
  if (s.type === "empty") return "New tab";
  return (_c = s.type) != null ? _c : "Tab";
}
var basename = (path) => path.split("/").pop().replace(/\.md$/, "");
var initials = (name) => name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "?";
var pad = (n) => String(n).padStart(2, "0");
var dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function timestamp() {
  const d = /* @__PURE__ */ new Date();
  return `${dayKey(d)}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
function fmtDur(sec) {
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
function hexToHsl(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}
var stripLucide = (id) => id.replace(/^lucide-/, "");
function renderIcon(el, ws) {
  el.empty();
  if (ws.icon) {
    (0, import_obsidian.setIcon)(el, ws.icon);
    if (el.querySelector("svg")) return;
    el.setText(ws.icon);
    return;
  }
  el.setText(initials(ws.name));
}
function confirmDialog(app, title, body, cta) {
  return new Promise((resolve) => {
    const m = new import_obsidian.Modal(app);
    let ok = false;
    m.titleEl.setText(title);
    m.contentEl.createEl("p", { text: body });
    new import_obsidian.Setting(m.contentEl).addButton((b) => b.setButtonText("Cancel").onClick(() => m.close())).addButton((b) => b.setButtonText(cta).setWarning().onClick(() => {
      ok = true;
      m.close();
    }));
    m.onClose = () => resolve(ok);
    m.open();
  });
}
var WorkspaceSuggest = class extends import_obsidian.SuggestModal {
  constructor(app, plugin, onPick) {
    super(app);
    this.plugin = plugin;
    this.onPick = onPick;
    this.modalEl.addClass("zen-ws-switcher");
    this.setPlaceholder(onPick ? "Move tab to workspace\u2026" : "Switch workspace, or type to find an open tab\u2026");
    this.setInstructions([
      { command: "1\u20139", purpose: "jump" },
      { command: "\u21B5", purpose: onPick ? "move here" : "switch" },
      { command: "esc", purpose: "close" }
    ]);
    this.inputEl.addEventListener("keydown", (e) => {
      if (!/^[1-9]$/.test(e.key) || this.inputEl.value !== "") return;
      const ws = this.plugin.visible()[Number(e.key) - 1];
      if (!ws) return;
      e.preventDefault();
      this.close();
      this.onChooseSuggestion({ kind: "ws", ws });
    });
  }
  getSuggestions(q) {
    const vis = this.plugin.visible();
    if (!q.trim()) return vis.map((ws) => ({ kind: "ws", ws }));
    const match = (0, import_obsidian.prepareFuzzySearch)(q.trim());
    const scored = [];
    for (const ws of vis) {
      const m = match(ws.name);
      if (m) scored.push({ item: { kind: "ws", ws }, score: m.score + 1 });
    }
    if (!this.onPick) {
      for (const ws of vis) {
        for (const tab of this.plugin.tabInfo(ws).tabs) {
          if (!tab.file) continue;
          const m = match(tab.title);
          if (m) scored.push({ item: { kind: "tab", ws, tab }, score: m.score });
        }
      }
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, 50).map((s) => s.item);
  }
  renderSuggestion(item, el) {
    var _a;
    const { ws } = item;
    el.addClass("zen-ws-suggestion");
    if ((_a = ws.appearance) == null ? void 0 : _a.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
    renderIcon(el.createDiv({ cls: "zen-ws-chip" }), ws);
    const body = el.createDiv({ cls: "zen-ws-suggestion-body" });
    const cur = ws.id === this.plugin.data.activeId;
    if (item.kind === "ws") {
      body.createDiv({ cls: "zen-ws-suggestion-name", text: ws.name });
      body.createDiv({ cls: "zen-ws-suggestion-meta", text: this.plugin.summary(ws) + (cur ? " \xB7 current" : "") });
      const idx = this.plugin.visible().indexOf(ws);
      if (idx < 9) el.createEl("kbd", { cls: "zen-ws-suggestion-key", text: String(idx + 1) });
    } else {
      body.createDiv({ cls: "zen-ws-suggestion-name", text: item.tab.title });
      body.createDiv({ cls: "zen-ws-suggestion-meta", text: `Open tab in ${ws.name}${cur ? " (current)" : ""}` });
    }
  }
  onChooseSuggestion(item) {
    if (item.kind === "tab") {
      this.plugin.jumpToTab(item.ws, item.tab.id);
      return;
    }
    if (this.onPick) this.onPick(item.ws);
    else this.plugin.switchTo(item.ws.id);
  }
};
var BackupSuggest = class extends import_obsidian.SuggestModal {
  constructor(app, files, onPick) {
    super(app);
    this.files = files;
    this.onPick = onPick;
    this.setPlaceholder("Pick a backup to restore (your current state is backed up first)\u2026");
  }
  getSuggestions(q) {
    return this.files.filter((f) => f.toLowerCase().includes(q.toLowerCase()));
  }
  renderSuggestion(f, el) {
    el.setText(backupLabel(f));
  }
  onChooseSuggestion(f) {
    this.onPick(f);
  }
};
var ClosedSuggest = class extends import_obsidian.SuggestModal {
  constructor(app, items, onPick) {
    super(app);
    this.items = items;
    this.onPick = onPick;
    this.setPlaceholder("Reopen a recently closed tab\u2026");
  }
  getSuggestions(q) {
    return this.items.filter((c) => c.title.toLowerCase().includes(q.toLowerCase()));
  }
  renderSuggestion(c, el) {
    el.createDiv({ text: c.title });
    const mins = Math.round((Date.now() - c.at) / 6e4);
    el.createDiv({ cls: "zen-ws-suggestion-meta", text: mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : `${fmtDur(mins * 60)} ago` });
  }
  onChooseSuggestion(c) {
    this.onPick(c);
  }
};
function backupLabel(f) {
  const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)_(.+)\.json$/.exec(f);
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} \xB7 ${m[5]}` : f.split("/").pop();
}
var KEEP = "__default__";
function editWorkspaceDialog(plugin, title, init) {
  return new Promise((resolve) => new WorkspaceEditModal(plugin, title, init, resolve).open());
}
var WorkspaceEditModal = class extends import_obsidian.Modal {
  constructor(plugin, heading, init, resolve) {
    super(plugin.app);
    this.plugin = plugin;
    this.heading = heading;
    this.resolve = resolve;
    this.done = false;
    this.query = "";
    this.form = { name: init.name, icon: init.icon, appearance: { ...init.appearance } };
    this.allIcons = (0, import_obsidian.getIconIds)().filter((id) => id.startsWith("lucide-"));
  }
  onOpen() {
    this.modalEl.addClass("zen-ws-edit");
    this.titleEl.setText(this.heading);
    const c = this.contentEl;
    const prev = c.createDiv({ cls: "zen-ws-preview" });
    this.previewChip = prev.createDiv({ cls: "zen-ws-chip mod-large" });
    this.previewName = prev.createDiv({ cls: "zen-ws-preview-name" });
    new import_obsidian.Setting(c).setName("Name").addText((t) => {
      t.setPlaceholder("e.g. Study").setValue(this.form.name).onChange((v) => {
        this.form.name = v;
        this.updatePreview();
      });
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.submit();
      });
      setTimeout(() => {
        t.inputEl.focus();
        t.inputEl.select();
      }, 0);
    });
    new import_obsidian.Setting(c).setName("Icon").setDesc("Pick one below, or type an emoji. Clear it to show initials.").addText((t) => {
      this.iconText = t.inputEl;
      t.setPlaceholder("emoji or icon").setValue(stripLucide(this.form.icon)).onChange((v) => {
        this.form.icon = v.trim();
        this.updatePreview();
        this.renderGrid();
      });
      t.inputEl.addClass("zen-ws-icon-text");
    }).addExtraButton((b) => b.setIcon("x").setTooltip("Use initials").onClick(() => this.setIconValue("")));
    const search = c.createEl("input", { cls: "zen-ws-icon-search", attr: { type: "search", placeholder: `Search ${this.allIcons.length} icons\u2026` } });
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      this.renderGrid();
    });
    this.gridEl = c.createDiv({ cls: "zen-ws-icon-grid" });
    this.renderGrid();
    new import_obsidian.Setting(c).setName("Color").setDesc("Tints the icon and background, and (if enabled in settings) Obsidian's accent.");
    this.swatchesEl = c.createDiv({ cls: "zen-ws-swatches" });
    this.renderSwatches();
    const def = this.plugin.data.defaultAppearance;
    const ap = this.form.appearance;
    new import_obsidian.Setting(c).setName("Theme").setDesc("Switches when you enter this workspace.").addDropdown((d) => {
      d.addOption(KEEP, `Use default (${(def == null ? void 0 : def.theme) || "Obsidian default"})`);
      d.addOption("", "Obsidian default");
      for (const t of this.plugin.installedThemes()) d.addOption(t, t);
      d.setValue(ap.theme === void 0 ? KEEP : ap.theme);
      d.onChange((v) => ap.theme = v === KEEP ? void 0 : v);
    });
    new import_obsidian.Setting(c).setName("Light / dark").addDropdown((d) => {
      var _a;
      d.addOption("", `Use default (${(def == null ? void 0 : def.mode) === "moonstone" ? "light" : "dark"})`);
      d.addOption("obsidian", "Dark");
      d.addOption("moonstone", "Light");
      d.setValue((_a = ap.mode) != null ? _a : "");
      d.onChange((v) => ap.mode = v || void 0);
    });
    new import_obsidian.Setting(c).addButton((b) => b.setButtonText("Cancel").onClick(() => this.close())).addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()));
    this.updatePreview();
  }
  onClose() {
    this.contentEl.empty();
    if (!this.done) this.resolve(null);
  }
  submit() {
    if (!this.form.name.trim()) {
      new import_obsidian.Notice("Name can't be empty.");
      return;
    }
    const ap = this.form.appearance;
    const clean = {};
    if (ap.theme !== void 0) clean.theme = ap.theme;
    if (ap.mode) clean.mode = ap.mode;
    if (ap.accent) clean.accent = ap.accent;
    this.done = true;
    this.resolve({ name: this.form.name.trim(), icon: this.form.icon.trim(), appearance: clean });
    this.close();
  }
  setIconValue(icon) {
    this.form.icon = icon;
    this.iconText.value = stripLucide(icon);
    this.updatePreview();
    this.renderGrid();
  }
  updatePreview() {
    const name = this.form.name.trim() || "Workspace";
    renderIcon(this.previewChip, { name, icon: this.form.icon });
    this.previewName.setText(name);
    const color = this.form.appearance.accent;
    for (const el of [this.previewChip, this.previewName]) {
      if (color) el.style.setProperty("--ws-color", color);
      else el.style.removeProperty("--ws-color");
    }
  }
  renderGrid() {
    const grid = this.gridEl;
    grid.empty();
    const q = this.query;
    const ids = q ? this.allIcons.filter((id) => id.includes(q)) : POPULAR_ICONS.map((n) => `lucide-${n}`).filter((id) => this.allIcons.includes(id));
    const selected = stripLucide(this.form.icon);
    for (const id of ids.slice(0, 120)) {
      const cell = grid.createDiv({ cls: "zen-ws-icon-cell", attr: { "aria-label": stripLucide(id) } });
      (0, import_obsidian.setIcon)(cell, id);
      if (stripLucide(id) === selected) cell.addClass("is-selected");
      cell.onclick = () => this.setIconValue(id);
    }
    if (ids.length === 0) grid.createDiv({ cls: "zen-ws-icon-empty", text: "No icons match." });
    else if (ids.length > 120) grid.createDiv({ cls: "zen-ws-icon-empty", text: `+${ids.length - 120} more, keep typing\u2026` });
  }
  renderSwatches() {
    var _a;
    const el = this.swatchesEl;
    el.empty();
    const ap = this.form.appearance;
    const pick = (c) => {
      ap.accent = c;
      this.renderSwatches();
      this.updatePreview();
    };
    const none = el.createDiv({ cls: "zen-ws-swatch mod-none", attr: { "aria-label": "No color" } });
    (0, import_obsidian.setIcon)(none, "ban");
    if (!ap.accent) none.addClass("is-selected");
    none.onclick = () => pick(void 0);
    for (const c of PRESET_COLORS) {
      const s = el.createDiv({ cls: "zen-ws-swatch", attr: { "aria-label": c } });
      s.style.setProperty("--ws-color", c);
      if (((_a = ap.accent) == null ? void 0 : _a.toLowerCase()) === c) s.addClass("is-selected");
      s.onclick = () => pick(c);
    }
    const isCustom = !!ap.accent && !PRESET_COLORS.includes(ap.accent.toLowerCase());
    const custom = el.createEl("label", { cls: "zen-ws-swatch mod-custom", attr: { "aria-label": "Custom color" } });
    if (isCustom) {
      custom.addClass("is-selected");
      custom.style.setProperty("--ws-color", ap.accent);
    } else (0, import_obsidian.setIcon)(custom, "pipette");
    const input = custom.createEl("input", { attr: { type: "color" } });
    input.value = ap.accent || "#7c3aed";
    input.addEventListener("change", () => pick(input.value));
  }
};
var ZenSettingTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const c = this.containerEl;
    const p = this.plugin;
    const s = p.cfg;
    c.empty();
    c.addClass("zen-ws-settings");
    const chipFor = (ws) => {
      var _a;
      const chip = createDiv({ cls: "zen-ws-chip" });
      if ((_a = ws.appearance) == null ? void 0 : _a.accent) chip.style.setProperty("--ws-color", ws.appearance.accent);
      renderIcon(chip, ws);
      return chip;
    };
    new import_obsidian.Setting(c).setName("Workspaces").setHeading();
    const vis = p.visible();
    vis.forEach((ws, i) => {
      const cur = ws.id === p.data.activeId;
      const row = new import_obsidian.Setting(c).setName(ws.name).setDesc(p.summary(ws) + (cur ? " \xB7 current" : ""));
      row.settingEl.prepend(chipFor(ws));
      row.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(async () => {
        await p.moveWorkspace(ws, -1);
        this.display();
      })).addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === vis.length - 1).onClick(async () => {
        await p.moveWorkspace(ws, 1);
        this.display();
      })).addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(async () => {
        await p.editWorkspace(ws);
        this.display();
      })).addExtraButton((b) => b.setIcon("copy").setTooltip("Duplicate").onClick(async () => {
        await p.duplicateWorkspace(ws);
        this.display();
      })).addExtraButton((b) => b.setIcon("archive").setTooltip("Archive").onClick(async () => {
        await p.archiveWorkspace(ws);
        this.display();
      })).addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(async () => {
        await p.deleteWorkspace(ws);
        this.display();
      }));
    });
    new import_obsidian.Setting(c).addButton((b) => b.setButtonText("New workspace").setCta().onClick(async () => {
      await p.createWorkspace(false);
      this.display();
    }));
    const archived = p.data.workspaces.filter((w) => w.archived);
    if (archived.length) {
      new import_obsidian.Setting(c).setName("Archived").setHeading();
      for (const ws of archived) {
        const row = new import_obsidian.Setting(c).setName(ws.name).setDesc(p.summary(ws));
        row.settingEl.prepend(chipFor(ws));
        row.addButton((b) => b.setButtonText("Unarchive").onClick(async () => {
          await p.unarchiveWorkspace(ws);
          this.display();
        })).addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(async () => {
          await p.deleteWorkspace(ws);
          this.display();
        }));
      }
    }
    new import_obsidian.Setting(c).setName("Essentials").setHeading();
    new import_obsidian.Setting(c).setDesc(`Notes pinned to the top of the strip in every workspace. Add one by dragging a tab or file onto the \u2605 area, from a file's right-click menu, or with the "Add / remove current note from essentials" command.`);
    for (const path of p.data.essentials) {
      new import_obsidian.Setting(c).setName(basename(path)).setDesc(path).addExtraButton((b) => b.setIcon("x").setTooltip("Remove").onClick(async () => {
        await p.toggleEssential(path);
        this.display();
      }));
    }
    const toggle = (name, desc, key) => new import_obsidian.Setting(c).setName(name).setDesc(desc).addToggle(
      (t) => t.setValue(s[key]).onChange(async (v) => {
        s[key] = v;
        await p.persist();
        p.refresh();
      })
    );
    new import_obsidian.Setting(c).setName("Switcher").setHeading();
    toggle("Hover card", "Show a workspace's tabs when you hover its icon. Click a tab to jump straight to it.", "hoverCard");
    toggle("Duplicate tab warning", "Warn when you open a note that's already open in another workspace.", "duplicateWarning");
    new import_obsidian.Setting(c).setName("Switching").setHeading();
    toggle("Show name on switch", "Briefly flash the workspace name in the middle of the screen.", "flashName");
    toggle("Switch animation", "A quick slide/fade of the tab area so switching reads as moving.", "animate");
    toggle("Per-workspace sidebars", "Each workspace remembers which sidebar panels are showing, whether the sidebars are collapsed, and their width.", "perWorkspaceSidebars");
    new import_obsidian.Setting(c).setName("Color & theme").setHeading();
    toggle("Use workspace color as accent", "Also recolor Obsidian's accent (links, buttons, checkboxes).", "colorAsAccent");
    toggle("Workspace background", "A faint gradient of the workspace color behind the ribbon and sidebars.", "background");
    new import_obsidian.Setting(c).setName("Background strength").addSlider((sl) => sl.setLimits(3, 30, 1).setValue(s.backgroundStrength).setDynamicTooltip().onChange(async (v) => {
      s.backgroundStrength = v;
      await p.persist();
      p.refresh();
    }));
    const def = p.data.defaultAppearance;
    new import_obsidian.Setting(c).setName("Default theme").setDesc(`Workspaces without their own theme use: ${(def == null ? void 0 : def.theme) || "Obsidian default"} (${(def == null ? void 0 : def.mode) === "moonstone" ? "light" : "dark"}).`).addButton((b) => b.setButtonText("Use current theme").onClick(async () => {
      await p.setDefaultThemeFromCurrent();
      this.display();
    }));
    new import_obsidian.Setting(c).setName("Time").setHeading();
    toggle("Track time per workspace", "Counts active time (Obsidian focused, not idle for 3+ min). Shown in the hover card, switcher and here.", "trackTime");
    new import_obsidian.Setting(c).setName("Backups").setHeading();
    new import_obsidian.Setting(c).setName("Automatic backups").setDesc(`Taken on startup, every 30 min while you work, and before deleting or restoring. The newest ${BACKUPS_KEPT} are kept.`).addButton((b) => b.setButtonText("Back up now").onClick(async () => {
      p.captureCurrent();
      await p.backup("manual");
      new import_obsidian.Notice("Workspaces backed up.");
      this.display();
    }));
    const list = c.createDiv({ cls: "zen-ws-backups" });
    p.listBackups().then((files) => {
      if (files.length === 0) {
        list.createDiv({ cls: "setting-item-description", text: "No backups yet." });
        return;
      }
      for (const f of files.slice(0, 10)) {
        new import_obsidian.Setting(list).setName(backupLabel(f)).addButton((b) => b.setButtonText("Restore").onClick(async () => {
          const ok = await confirmDialog(
            this.app,
            "Restore this backup?",
            `Workspaces will be replaced with the ones from ${backupLabel(f)}. Your current state is backed up first.`,
            "Restore"
          );
          if (!ok) return;
          await p.restoreBackup(f);
          this.display();
        }));
      }
      if (files.length > 10) list.createDiv({ cls: "setting-item-description", text: `\u2026and ${files.length - 10} older (use the "Restore workspaces from backup\u2026" command).` });
    });
  }
};
