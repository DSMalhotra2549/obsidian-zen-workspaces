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
  duplicateWarning: true,
  flashName: true,
  animate: true,
  perWorkspaceSidebars: true,
  colorAsAccent: true,
  trackTime: true,
  keepLoaded: 3
};
var defaultData = () => ({ workspaces: [], activeId: null, settings: { ...DEFAULT_SETTINGS }, mru: [] });
var BACKUP_EVERY_MS = 30 * 6e4;
var BACKUPS_KEPT = 30;
var CLOSED_KEPT = 10;
var AUTOSAVE_DELAY_MS = 1500;
var TIME_TICK_S = 30;
var TIME_SAVE_EVERY_MS = 5 * 6e4;
var IDLE_AFTER_MS = 3 * 6e4;
var TIME_DAYS_KEPT = 90;
var DAY_MS = 864e5;
var WHEEL_COOLDOWN_MS = 180;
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
var ZenWorkspaces = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.switching = false;
    this.stripEl = null;
    this.flashEl = null;
    this.animTimer = 0;
    this.lastWheel = 0;
    this.hover = new HoverCard(this);
    this.recent = new RecentSwitcher(this);
    this.lastBackup = 0;
    // drag & drop
    this.dragWsId = null;
    this.draggedLeaf = null;
    this.draggedFile = null;
    // recently-closed tracking
    /** Open tabs in the current workspace as of the last layout change. */
    this.snapshot = /* @__PURE__ */ new Map();
    /** Leaf ids that left on purpose (moved / deduplicated), so they aren't recorded as closed. */
    this.movedIds = /* @__PURE__ */ new Set();
    // duplicate warning
    /** Restoring a layout fires file-open; don't warn during that window. */
    this.quietUntil = 0;
    this.lastWarned = null;
    // time tracking
    this.lastActivity = Date.now();
    this.lastSave = Date.now();
    // saving
    /** JSON of what's on disk, so unchanged data isn't rewritten (fewer Google Drive uploads / conflicts). */
    this.lastWritten = "";
    // instant switching
    /** Detached, still-loaded main areas of other workspaces (workspace id → root split), oldest first. */
    this.loaded = /* @__PURE__ */ new Map();
    // scroll / cursor restore for tabs that load later (background tabs are deferred)
    this.pendingEState = /* @__PURE__ */ new Map();
    this.autoSave = (0, import_obsidian.debounce)(() => {
      if (this.switching) return;
      this.captureCurrent();
      this.persist();
    }, AUTOSAVE_DELAY_MS, true);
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
    this.statusEl.setAttr("aria-label", "Switch workspace");
    this.statusEl.onclick = () => new WorkspaceSuggest(this.app, this).open();
    this.addSettingTab(new ZenSettingTab(this.app, this));
    this.registerCommands();
    this.app.workspace.onLayoutReady(async () => {
      var _a2, _b, _c;
      (_b = (_a2 = this.data).defaultAppearance) != null ? _b : _a2.defaultAppearance = this.readAppearance();
      if (this.data.workspaces.length === 0) {
        const ws = this.makeWorkspace("Main");
        this.data.workspaces.push(ws);
        this.data.activeId = ws.id;
        this.captureCurrent();
      }
      if (!this.current() || this.current().archived) {
        const first = (_c = this.visible()[0]) != null ? _c : this.data.workspaces[0];
        if (first.archived) delete first.archived;
        this.data.activeId = first.id;
      }
      this.touchMru(this.data.activeId);
      await this.backup("startup");
      await this.persist();
      this.applyAppearance(this.current());
      this.snapshot = this.takeSnapshot();
      this.quietUntil = Date.now() + 1500;
      this.render();
      this.restoreEState(this.current());
      this.registerEvent(this.app.workspace.on("layout-change", () => {
        var _a3;
        if (!((_a3 = this.stripEl) == null ? void 0 : _a3.isConnected)) this.render();
        this.trackClosed();
        this.autoSave();
      }));
      this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => this.applyPendingEState(leaf)));
      this.registerEvent(this.app.workspace.on("file-open", (file) => this.checkDuplicate(file)));
      this.registerEvent(this.app.workspace.on("css-change", () => this.adoptAppearance()));
      this.registerEvent(this.app.workspace.on("quit", () => {
        if (this.switching) return;
        this.autoSave.cancel();
        this.captureCurrent();
        this.saveNow();
      }));
      this.registerInterval(window.setInterval(() => {
        var _a3;
        if (!((_a3 = this.stripEl) == null ? void 0 : _a3.isConnected)) this.render();
      }, 2e3));
      this.registerInterval(window.setInterval(() => this.tickTime(), TIME_TICK_S * 1e3));
    });
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file.path, oldPath)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.onDelete(file.path)));
    const markActive = () => {
      this.lastActivity = Date.now();
    };
    for (const ev of ["keydown", "mousedown", "wheel", "mousemove"]) {
      this.registerDomEvent(document, ev, markActive, { passive: true });
    }
    this.registerDomEvent(document, "dragstart", (e) => {
      var _a2, _b, _c;
      this.draggedLeaf = null;
      this.draggedFile = null;
      const target = e.target;
      const header = (_a2 = target == null ? void 0 : target.closest) == null ? void 0 : _a2.call(target, ".workspace-tab-header");
      if (header) {
        this.app.workspace.iterateRootLeaves((l) => {
          if (l.tabHeaderEl === header) this.draggedLeaf = l;
        });
        return;
      }
      const path = (_c = (_b = target == null ? void 0 : target.closest) == null ? void 0 : _b.call(target, "[data-path]")) == null ? void 0 : _c.getAttribute("data-path");
      const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
      if (file instanceof import_obsidian.TFile) this.draggedFile = file;
    }, { capture: true });
    this.registerDomEvent(document, "dragend", () => {
      this.draggedLeaf = null;
      this.draggedFile = null;
    }, { capture: true });
  }
  onunload() {
    var _a, _b;
    this.autoSave.cancel();
    if (!this.switching && this.current()) {
      this.captureCurrent();
      this.saveNow();
    }
    window.clearTimeout(this.animTimer);
    this.unloadAll();
    (_a = this.stripEl) == null ? void 0 : _a.remove();
    this.applyAccent(void 0);
    (_b = this.flashEl) == null ? void 0 : _b.remove();
    this.hover.hide();
    this.recent.end();
  }
  // ============================================================
  // State
  // ============================================================
  current() {
    return this.data.workspaces.find((w) => w.id === this.data.activeId);
  }
  /** Non-archived workspaces, in strip order. */
  visible() {
    return this.data.workspaces.filter((w) => !w.archived);
  }
  /** Visible workspaces, most recently used first. */
  recentList() {
    const byId = new Map(this.visible().map((w) => [w.id, w]));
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
  touchMru(id) {
    this.data.mru = [id, ...this.data.mru.filter((x) => x !== id)];
  }
  makeWorkspace(name, icon = "", appearance = {}) {
    return { id: rid(), name, icon, main: null, active: null, appearance };
  }
  /** Save the live layout (and sidebars) into the current workspace. */
  captureCurrent() {
    var _a, _b;
    const ws = this.current();
    if (!ws) return;
    const layout = this.app.workspace.getLayout();
    ws.main = layout.main;
    ws.active = (_a = layout.active) != null ? _a : null;
    if (this.cfg.perWorkspaceSidebars) {
      ws.sidebars = { left: sideState(this.app.workspace.leftSplit), right: sideState(this.app.workspace.rightSplit) };
    }
    ws.eState = this.readEState((_b = ws.eState) != null ? _b : {});
  }
  /** Write data.json, but only if something actually changed. */
  async persist() {
    const json = JSON.stringify(this.data);
    if (json !== this.lastWritten) {
      await this.saveData(this.data);
      this.lastWritten = json;
    }
    this.lastSave = Date.now();
    if (Date.now() - this.lastBackup > BACKUP_EVERY_MS) await this.backup("auto");
  }
  /**
   * Write data.json synchronously, for quit / unload, where an async save can be cut off.
   * Falls back to the normal async save if the file system isn't reachable.
   */
  saveNow() {
    var _a, _b, _c;
    const json = JSON.stringify(this.data);
    if (json === this.lastWritten) return;
    try {
      const full = (_b = (_a = this.app.vault.adapter).getFullPath) == null ? void 0 : _b.call(_a, `${this.manifest.dir}/data.json`);
      const fs = (_c = window.require) == null ? void 0 : _c.call(window, "fs");
      if (full && fs) {
        fs.writeFileSync(full, JSON.stringify(this.data, null, 2));
        this.lastWritten = json;
        return;
      }
    } catch (e) {
      console.error("Zen Workspaces: quick save failed, falling back", e);
    }
    void this.saveData(this.data);
  }
  // ============================================================
  // Scroll / cursor position per tab
  // ============================================================
  /** Read each live tab's scroll/cursor. Tabs that haven't loaded yet keep what was saved before. */
  readEState(prev) {
    const out = {};
    this.app.workspace.iterateRootLeaves((leaf) => {
      const id = leaf.id;
      if (this.pendingEState.has(id)) {
        out[id] = this.pendingEState.get(id);
        return;
      }
      if (leaf.isDeferred) {
        if (prev[id]) out[id] = prev[id];
        return;
      }
      try {
        const s = leaf.getEphemeralState();
        if (s && Object.keys(s).length) out[id] = JSON.parse(JSON.stringify(s));
      } catch (e) {
      }
    });
    return out;
  }
  /** Put tabs back where they were. Background tabs get theirs when they're first shown. */
  restoreEState(ws) {
    var _a;
    this.pendingEState.clear();
    const saved = (_a = ws.eState) != null ? _a : {};
    this.app.workspace.iterateRootLeaves((leaf) => {
      const s = saved[leaf.id];
      if (!s) return;
      const l = leaf;
      if (l.isDeferred || l.isVisible && !l.isVisible()) this.pendingEState.set(l.id, s);
      else setEState(leaf, s);
    });
  }
  async applyPendingEState(leaf) {
    var _a;
    const id = leaf == null ? void 0 : leaf.id;
    if (!leaf || !this.pendingEState.has(id)) return;
    const s = this.pendingEState.get(id);
    this.pendingEState.delete(id);
    try {
      await ((_a = leaf.loadIfDeferred) == null ? void 0 : _a.call(leaf));
    } catch (e) {
      return;
    }
    setEState(leaf, s);
  }
  /** Tabs of a workspace (read live for the current one). */
  tabInfo(ws) {
    const main = ws.id === this.data.activeId ? this.app.workspace.getLayout().main : ws.main;
    const tabs = [];
    eachLeaf(main, (l) => {
      var _a, _b, _c, _d, _e;
      return tabs.push({
        id: l.id,
        title: leafTitle(l),
        type: (_b = (_a = l.state) == null ? void 0 : _a.type) != null ? _b : "",
        file: (_d = (_c = l.state) == null ? void 0 : _c.state) == null ? void 0 : _d.file,
        pinned: !!(l.pinned || ((_e = l.state) == null ? void 0 : _e.pinned))
      });
    });
    return tabs;
  }
  /** "5 tabs · 25m today · 2h 14m this week · current" */
  summary(ws) {
    const parts = [plural(this.tabInfo(ws).length, "tab")];
    if (this.cfg.trackTime) {
      const { today, week } = this.timeStats(ws);
      if (today >= 60) parts.push(`${fmtDur(today)} today`);
      if (week >= 60) parts.push(`${fmtDur(week)} this week`);
    }
    if (ws.id === this.data.activeId) parts.push("current");
    return parts.join(" \xB7 ");
  }
  // ============================================================
  // Switching
  // ============================================================
  async switchTo(id) {
    if (this.switching || id === this.data.activeId) return;
    const target = this.data.workspaces.find((w) => w.id === id);
    if (!target) return;
    const list = this.visible();
    const dir = list.indexOf(target) > list.findIndex((w) => w.id === this.data.activeId) ? 1 : -1;
    this.switching = true;
    this.autoSave.cancel();
    this.hover.hide();
    this.quietUntil = Date.now() + 1e3;
    const prevId = this.data.activeId;
    try {
      this.captureCurrent();
      this.data.activeId = id;
      this.touchMru(id);
      this.render();
      await this.enter(target, prevId);
      if (this.cfg.animate) this.animateMain(dir);
      if (this.cfg.flashName) this.flash(target);
      await this.persist();
    } catch (e) {
      this.data.activeId = prevId;
      console.error("Zen Workspaces: switch failed", e);
      new import_obsidian.Notice("Zen Workspaces: couldn't switch workspace (see console).");
    } finally {
      this.switching = false;
      this.snapshot = this.takeSnapshot();
      this.render();
    }
  }
  /**
   * Apply a workspace's appearance, tabs and sidebars.
   * `leavingId` is the workspace being left; its tabs may stay loaded in the background.
   */
  async enter(ws, leavingId = null) {
    this.applyAppearance(ws);
    const fresh = !ws.main;
    if (fresh) Object.assign(ws, emptyMain());
    let swapped = false;
    try {
      swapped = await this.swapMain(ws, leavingId);
    } catch (e) {
      console.error("Zen Workspaces: fast switch failed, doing a full reload", e);
    }
    if (!swapped) {
      const layout = this.app.workspace.getLayout();
      layout.main = ws.main;
      if (ws.active) layout.active = ws.active;
      await this.app.workspace.changeLayout(layout);
    }
    if (fresh) this.captureCurrent();
    this.restoreEState(ws);
    if (this.cfg.perWorkspaceSidebars && ws.sidebars) {
      try {
        applySideState(this.app.workspace.leftSplit, ws.sidebars.left);
        applySideState(this.app.workspace.rightSplit, ws.sidebars.right);
      } catch (e) {
        console.error("Zen Workspaces: couldn't restore sidebars", e);
      }
    }
  }
  /**
   * Replace only the main tab area, leaving the sidebars (file explorer etc.) alone, which is much
   * faster than changeLayout. Mirrors what Obsidian's setLayout does for the main area.
   * The outgoing area is kept loaded (detached from the page) if `keepId` is set and the setting allows.
   * Returns false, having changed nothing, if Obsidian's internals don't look as expected.
   */
  async swapMain(ws, keepId) {
    var _a, _b, _c, _d, _e;
    const w = this.app.workspace;
    const old = w.rootSplit;
    if (typeof w.deserializeLayout !== "function" || !((_a = old == null ? void 0 : old.containerEl) == null ? void 0 : _a.parentElement)) return false;
    let next = this.loaded.get(ws.id);
    if (!next) {
      next = await w.deserializeLayout(structuredClone(ws.main), "root");
      if (!(next == null ? void 0 : next.containerEl)) return false;
      if (next.direction !== "vertical") {
        (_b = next.setDirection) == null ? void 0 : _b.call(next, "vertical");
        (_c = next.recomputeChildrenDimensions) == null ? void 0 : _c.call(next);
      }
    }
    this.loaded.delete(ws.id);
    old.containerEl.replaceWith(next.containerEl);
    w.rootSplit = next;
    let leaf = ws.active ? this.app.workspace.getLeafById(ws.active) : null;
    if (!leaf || leaf.getRoot() !== next) leaf = this.app.workspace.getMostRecentLeaf(next);
    if (leaf) this.app.workspace.setActiveLeaf(leaf, { focus: true });
    const loads = [];
    this.app.workspace.iterateRootLeaves((l) => {
      var _a2, _b2;
      if ((_a2 = l.isVisible) == null ? void 0 : _a2.call(l)) loads.push(Promise.resolve((_b2 = l.loadIfDeferred) == null ? void 0 : _b2.call(l)).catch((e) => console.error("Zen Workspaces: tab failed to load", e)));
    });
    await Promise.all(loads);
    (_d = next.recomputeChildrenDimensions) == null ? void 0 : _d.call(next);
    if (keepId && keepId !== ws.id && this.cfg.keepLoaded > 0) {
      this.loaded.set(keepId, old);
      this.trimCache();
    } else {
      void unloadRoot(old);
    }
    if (typeof w.onLayoutChange === "function") w.onLayoutChange();
    else this.app.workspace.trigger("layout-change");
    (_e = w.requestActiveLeafEvents) == null ? void 0 : _e.call(w);
    this.app.workspace.trigger("resize");
    return true;
  }
  /** Unload background workspaces beyond the "keep loaded" limit, least recently used first. */
  trimCache() {
    while (this.loaded.size > this.cfg.keepLoaded) {
      const [id, root] = this.loaded.entries().next().value;
      this.loaded.delete(id);
      void unloadRoot(root);
    }
  }
  /** Forget a background workspace's loaded tabs (its saved layout was changed directly). */
  evict(id) {
    const root = this.loaded.get(id);
    if (!root) return;
    this.loaded.delete(id);
    void unloadRoot(root);
  }
  unloadAll() {
    for (const root of this.loaded.values()) void unloadRoot(root);
    this.loaded.clear();
    this.pendingEState.clear();
  }
  /** Switch to a workspace and focus one of its tabs. */
  async jumpToTab(ws, leafId) {
    this.hover.hide();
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
  // ============================================================
  // Managing workspaces
  // ============================================================
  async createWorkspace(switchToIt = true) {
    const res = await editWorkspaceDialog(this, "New workspace", { name: "", icon: "", appearance: {} });
    if (!res) return;
    const ws = this.makeWorkspace(res.name, res.icon, res.appearance);
    this.data.workspaces.push(ws);
    await this.persist();
    this.render();
    if (switchToIt) await this.switchTo(ws.id);
  }
  async duplicateWorkspace(src) {
    var _a;
    if (src.id === this.data.activeId) this.captureCurrent();
    const res = await editWorkspaceDialog(this, "Duplicate workspace", {
      name: `${src.name} copy`,
      icon: src.icon,
      appearance: { ...src.appearance }
    });
    if (!res) return;
    const ws = this.makeWorkspace(res.name, res.icon, res.appearance);
    if (src.main) {
      const { node, ids } = cloneWithNewIds(src.main);
      ws.main = node;
      ws.active = src.active ? (_a = ids.get(src.active)) != null ? _a : null : null;
      if (src.eState) {
        const mapped = {};
        for (const [oldId, st] of Object.entries(src.eState)) {
          const newId = ids.get(oldId);
          if (newId) mapped[newId] = structuredClone(st);
        }
        if (Object.keys(mapped).length) ws.eState = mapped;
      }
    }
    if (src.sidebars) ws.sidebars = structuredClone(src.sidebars);
    const list = this.data.workspaces;
    list.splice(list.indexOf(src) + 1, 0, ws);
    await this.persist();
    await this.switchTo(ws.id);
  }
  async editWorkspace(ws) {
    var _a;
    const res = await editWorkspaceDialog(this, "Edit workspace", { name: ws.name, icon: ws.icon, appearance: (_a = ws.appearance) != null ? _a : {} });
    if (!res) return;
    Object.assign(ws, res);
    await this.persist();
    if (ws.id === this.data.activeId) this.applyAppearance(ws);
    this.render();
  }
  /** If `ws` is current, switch to the most recent other workspace. False if there's nowhere to go. */
  async leave(ws) {
    if (ws.id !== this.data.activeId) return true;
    const other = this.recentList().find((w) => w.id !== ws.id);
    if (!other) return false;
    await this.switchTo(other.id);
    return true;
  }
  async deleteWorkspace(ws) {
    if (!ws.archived && this.visible().length < 2) {
      new import_obsidian.Notice("Can't delete the only workspace.");
      return false;
    }
    const ok = await confirmDialog(
      this.app,
      `Delete "${ws.name}"?`,
      `Its ${plural(this.tabInfo(ws).length, "tab")} will be closed. A backup is taken first, so you can restore it.`,
      "Delete"
    );
    if (!ok) return false;
    await this.backup("before-delete");
    if (!await this.leave(ws)) return false;
    this.evict(ws.id);
    this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
    this.data.mru = this.data.mru.filter((id) => id !== ws.id);
    await this.persist();
    this.render();
    return true;
  }
  async setArchived(ws, archived) {
    if (archived) {
      if (this.visible().length < 2) {
        new import_obsidian.Notice("Can't archive the only workspace.");
        return;
      }
      if (!await this.leave(ws)) return;
      this.evict(ws.id);
    }
    ws.archived = archived || void 0;
    await this.persist();
    this.render();
    if (archived) new import_obsidian.Notice(`Archived "${ws.name}". Find it in Settings \u2192 Zen Workspaces.`);
  }
  /** Swap with the neighbouring visible workspace. */
  async moveWorkspace(ws, dir) {
    const vis = this.visible();
    const neighbour = vis[vis.indexOf(ws) + dir];
    if (!neighbour) return;
    const list = this.data.workspaces;
    const a = list.indexOf(ws), b = list.indexOf(neighbour);
    [list[a], list[b]] = [list[b], list[a]];
    await this.persist();
    this.render();
  }
  /** Drag-reorder: put workspace `id` before or after `target`. */
  async reorder(id, target, after) {
    const list = this.data.workspaces;
    const moving = list.find((w) => w.id === id);
    if (!moving || moving === target) return;
    list.splice(list.indexOf(moving), 1);
    list.splice(list.indexOf(target) + (after ? 1 : 0), 0, moving);
    await this.persist();
    this.render();
  }
  // ============================================================
  // Moving tabs between workspaces
  // ============================================================
  /** Append a tab (view state) to a workspace's saved layout and select it. Returns the new leaf id. */
  addTabTo(target, state, pinned = false) {
    var _a;
    this.evict(target.id);
    (_a = target.main) != null ? _a : target.main = emptyMain().main;
    let tabs = findFirstTabs(target.main);
    if (!tabs) {
      target.main = emptyMain().main;
      tabs = findFirstTabs(target.main);
    }
    tabs.children = tabs.children.filter((c) => {
      var _a2;
      return ((_a2 = c.state) == null ? void 0 : _a2.type) !== "empty";
    });
    const leafId = rid();
    const leafNode = { id: leafId, type: "leaf", state };
    if (pinned) leafNode.pinned = true;
    tabs.children.push(leafNode);
    tabs.currentTab = tabs.children.length - 1;
    target.active = leafId;
    return leafId;
  }
  async moveLeafTo(leaf, target) {
    var _a;
    if (target.id === this.data.activeId) return;
    const state = leaf.getViewState();
    const newId = this.addTabTo(target, state, !!leaf.pinned);
    try {
      const eState = leaf.getEphemeralState();
      if (eState && Object.keys(eState).length) {
        (_a = target.eState) != null ? _a : target.eState = {};
        target.eState[newId] = JSON.parse(JSON.stringify(eState));
      }
    } catch (e) {
    }
    if (state.type !== "empty") this.movedIds.add(leaf.id);
    leaf.detach();
    this.captureCurrent();
    await this.persist();
    this.render();
    new import_obsidian.Notice(`Moved tab to "${target.name}"`);
  }
  async openFileIn(file, target) {
    var _a, _b, _c;
    if (target.id === this.data.activeId) {
      await this.app.workspace.getLeaf("tab").openFile(file);
      return;
    }
    const type = (_c = (_b = (_a = this.app.viewRegistry) == null ? void 0 : _a.getTypeByExtension) == null ? void 0 : _b.call(_a, file.extension)) != null ? _c : "markdown";
    this.addTabTo(target, { type, state: { file: file.path }, title: file.basename });
    await this.persist();
    this.render();
    new import_obsidian.Notice(`Opened "${file.basename}" in "${target.name}"`);
  }
  closeUnpinned() {
    const leaves = [];
    this.app.workspace.iterateRootLeaves((l) => {
      if (!l.pinned) leaves.push(l);
    });
    for (const l of leaves) l.detach();
  }
  // ============================================================
  // Recently closed
  // ============================================================
  takeSnapshot() {
    const m = /* @__PURE__ */ new Map();
    this.app.workspace.iterateRootLeaves((l) => {
      const state = l.getViewState();
      if (state.type !== "empty") m.set(l.id, { state, title: l.getDisplayText() });
    });
    return m;
  }
  /** Compare against the last snapshot; tabs that disappeared were closed. */
  trackClosed() {
    var _a, _b, _c;
    if (this.switching) return;
    const ws = this.current();
    const now = this.takeSnapshot();
    if (ws) {
      for (const [id, v] of this.snapshot) {
        if (now.has(id) || this.movedIds.delete(id)) continue;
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
    this.hover.hide();
    ws.closed = ((_a = ws.closed) != null ? _a : []).filter((c) => c !== entry);
    if (ws.id === this.data.activeId) {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState(entry.state);
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    } else {
      const id = this.addTabTo(ws, entry.state);
      await this.persist();
      await this.jumpToTab(ws, id);
    }
  }
  // ============================================================
  // Renames / deletes (Obsidian keeps the current workspace's live tabs up to date itself)
  // ============================================================
  onRename(newPath, oldPath) {
    var _a;
    const fix = (p) => p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : p;
    const rewrite = (state) => {
      var _a2;
      const f = (_a2 = state == null ? void 0 : state.state) == null ? void 0 : _a2.file;
      if (!f || fix(f) === f) return null;
      return state.state.file = fix(f);
    };
    let changed = false;
    for (const ws of this.data.workspaces) {
      if (ws.id !== this.data.activeId) {
        let wsChanged = false;
        eachLeaf(ws.main, (l) => {
          const nf = rewrite(l.state);
          if (!nf) return;
          if (l.state.title) l.state.title = basename(nf);
          wsChanged = true;
          changed = true;
        });
        if (wsChanged && this.loaded.has(ws.id)) {
          const root = this.loaded.get(ws.id);
          if (leavesUnder(root).some((l) => l.isDeferred)) this.evict(ws.id);
        }
      }
      for (const c of (_a = ws.closed) != null ? _a : []) {
        const nf = rewrite(c.state);
        if (nf) {
          c.title = basename(nf);
          changed = true;
        }
      }
    }
    if (changed) {
      this.persist();
      this.render();
    }
  }
  onDelete(path) {
    var _a;
    const gone = (p) => !!p && (p === path || p.startsWith(path + "/"));
    let changed = false;
    for (const ws of this.data.workspaces) {
      if (ws.id !== this.data.activeId && removeLeaves(ws, (l) => {
        var _a2, _b;
        return gone((_b = (_a2 = l.state) == null ? void 0 : _a2.state) == null ? void 0 : _b.file);
      })) {
        this.evict(ws.id);
        changed = true;
      }
      if ((_a = ws.closed) == null ? void 0 : _a.length) {
        const before = ws.closed.length;
        ws.closed = ws.closed.filter((c) => {
          var _a2, _b;
          return !gone((_b = (_a2 = c.state) == null ? void 0 : _a2.state) == null ? void 0 : _b.file);
        });
        if (ws.closed.length !== before) changed = true;
      }
    }
    if (changed) {
      this.persist();
      this.render();
    }
  }
  // ============================================================
  // Duplicate warning
  // ============================================================
  checkDuplicate(file) {
    if (!this.cfg.duplicateWarning || !file || this.switching || Date.now() < this.quietUntil) return;
    if (this.lastWarned === file.path) return;
    const hits = [];
    for (const ws of this.visible()) {
      if (ws.id === this.data.activeId) continue;
      const t = this.tabInfo(ws).find((t2) => t2.file === file.path);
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
      row.createEl("button", { text: `Go to ${hits[0].ws.name}` }).onclick = async (e) => {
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
      row.createEl("button", { text: "Keep both" }).onclick = (e) => {
        e.stopPropagation();
        notice.hide();
      };
    }), 8e3);
  }
  // ============================================================
  // Time tracking
  // ============================================================
  tickTime() {
    var _a, _b;
    if (!this.cfg.trackTime || this.switching) return;
    if (!document.hasFocus() || Date.now() - this.lastActivity > IDLE_AFTER_MS) return;
    const ws = this.current();
    if (!ws) return;
    const k = dayKey(/* @__PURE__ */ new Date());
    (_a = ws.time) != null ? _a : ws.time = {};
    ws.time[k] = ((_b = ws.time[k]) != null ? _b : 0) + TIME_TICK_S;
    if (Date.now() - this.lastSave > TIME_SAVE_EVERY_MS) this.persist();
  }
  pruneTime() {
    var _a;
    const cutoff = dayKey(new Date(Date.now() - TIME_DAYS_KEPT * DAY_MS));
    for (const ws of this.data.workspaces) {
      for (const k of Object.keys((_a = ws.time) != null ? _a : {})) if (k < cutoff) delete ws.time[k];
    }
  }
  timeStats(ws) {
    var _a, _b, _c;
    const t = (_a = ws.time) != null ? _a : {};
    let week = 0;
    for (let i = 0; i < 7; i++) week += (_b = t[dayKey(new Date(Date.now() - i * DAY_MS))]) != null ? _b : 0;
    return { today: (_c = t[dayKey(/* @__PURE__ */ new Date())]) != null ? _c : 0, week };
  }
  // ============================================================
  // Appearance
  // ============================================================
  readAppearance() {
    var _a, _b, _c;
    const a = this.app;
    return { theme: (_b = (_a = a.customCss) == null ? void 0 : _a.theme) != null ? _b : "", mode: (_c = a.vault.getConfig("theme")) != null ? _c : "obsidian" };
  }
  installedThemes() {
    var _a, _b;
    return Object.keys((_b = (_a = this.app.customCss) == null ? void 0 : _a.themes) != null ? _b : {}).sort((x, y) => x.localeCompare(y));
  }
  async setDefaultThemeFromCurrent() {
    this.data.defaultAppearance = this.readAppearance();
    await this.persist();
    new import_obsidian.Notice(`Default theme set to "${this.data.defaultAppearance.theme || "Obsidian default"}".`);
  }
  /** Apply a workspace's theme / light-dark mode / accent, falling back to the defaults. */
  applyAppearance(ws) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _i;
    const a = this.app;
    const def = (_a = this.data.defaultAppearance) != null ? _a : this.readAppearance();
    const theme = (_c = (_b = ws.appearance) == null ? void 0 : _b.theme) != null ? _c : def.theme;
    const mode = (_e = (_d = ws.appearance) == null ? void 0 : _d.mode) != null ? _e : def.mode;
    const cur = this.readAppearance();
    try {
      if (theme !== cur.theme) (_g = (_f = a.customCss) == null ? void 0 : _f.setTheme) == null ? void 0 : _g.call(_f, theme);
      if (mode !== cur.mode) {
        if (typeof a.changeTheme === "function") a.changeTheme(mode);
        else if (typeof a.setTheme === "function") a.setTheme(mode);
        else {
          a.vault.setConfig("theme", mode);
          (_h = a.updateTheme) == null ? void 0 : _h.call(a);
        }
      }
    } catch (e) {
      console.error("Zen Workspaces: couldn't apply theme", e);
    }
    this.applyAccent((_i = ws.appearance) == null ? void 0 : _i.accent);
  }
  /**
   * If the live theme/mode no longer matches what the current workspace would apply
   * (user changed it in Obsidian's Appearance settings), store it on the workspace.
   * Our own switches leave live == expected, so they're ignored.
   */
  adoptAppearance() {
    var _a, _b, _c, _d;
    if (this.switching) return;
    const ws = this.current();
    if (!ws) return;
    const def = (_a = this.data.defaultAppearance) != null ? _a : this.readAppearance();
    const cur = this.readAppearance();
    const ap = { ...(_b = ws.appearance) != null ? _b : {} };
    let changed = false;
    if (cur.theme !== ((_c = ap.theme) != null ? _c : def.theme)) {
      if (cur.theme === def.theme) delete ap.theme;
      else ap.theme = cur.theme;
      changed = true;
    }
    if (cur.mode !== ((_d = ap.mode) != null ? _d : def.mode)) {
      if (cur.mode === def.mode) delete ap.mode;
      else ap.mode = cur.mode;
      changed = true;
    }
    if (!changed) return;
    ws.appearance = ap;
    void this.persist();
  }
  /** Override Obsidian's accent with the workspace color (if enabled). */
  applyAccent(hex) {
    const hsl = hex && this.cfg.colorAsAccent ? hexToHsl(hex) : null;
    if (!hsl) {
      document.body.removeClass("zen-ws-has-accent");
      document.body.setCssProps({ "--zen-ws-accent-h": "", "--zen-ws-accent-s": "", "--zen-ws-accent-l": "" });
      return;
    }
    const [h, s, l] = hsl;
    document.body.setCssProps({ "--zen-ws-accent-h": String(h), "--zen-ws-accent-s": `${s}%`, "--zen-ws-accent-l": `${l}%` });
    document.body.addClass("zen-ws-has-accent");
  }
  /** Re-apply after a settings change. */
  refresh() {
    var _a, _b;
    this.applyAccent((_b = (_a = this.current()) == null ? void 0 : _a.appearance) == null ? void 0 : _b.accent);
    this.render();
  }
  // ============================================================
  // Switch effects
  // ============================================================
  rootEl() {
    var _a;
    return (_a = this.app.workspace.rootSplit) == null ? void 0 : _a.containerEl;
  }
  animateMain(dir) {
    const el = this.rootEl();
    if (!el) return;
    window.clearTimeout(this.animTimer);
    el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev");
    void el.offsetWidth;
    el.addClass(dir > 0 ? "zen-ws-enter-next" : "zen-ws-enter-prev");
    this.animTimer = window.setTimeout(() => el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev"), 300);
  }
  flash(ws) {
    var _a, _b, _c;
    (_a = this.flashEl) == null ? void 0 : _a.remove();
    const r = (_c = (_b = this.rootEl()) == null ? void 0 : _b.getBoundingClientRect()) != null ? _c : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const el = document.body.createDiv({ cls: "zen-ws-flash" });
    el.setCssProps({ left: `${r.left + r.width / 2}px`, top: `${r.top + r.height * 0.42}px` });
    tint(el, ws);
    renderIcon(el.createDiv({ cls: "zen-ws-flash-icon" }), ws);
    el.createDiv({ cls: "zen-ws-flash-name", text: ws.name });
    this.flashEl = el;
    window.setTimeout(() => {
      el.remove();
      if (this.flashEl === el) this.flashEl = null;
    }, 1e3);
  }
  // ============================================================
  // Backups
  // ============================================================
  get backupDir() {
    return `${this.manifest.dir}/backups`;
  }
  /** Write a timestamped snapshot of all workspaces, keeping the newest BACKUPS_KEPT. Never throws. */
  async backup(reason) {
    try {
      const ad = this.app.vault.adapter;
      if (!await ad.exists(this.backupDir)) await ad.mkdir(this.backupDir);
      await ad.write(`${this.backupDir}/${timestamp()}_${reason}.json`, JSON.stringify(this.data, null, 1));
      this.lastBackup = Date.now();
      for (const f of (await this.listBackups()).slice(BACKUPS_KEPT)) await ad.remove(f);
    } catch (e) {
      console.error("Zen Workspaces: backup failed", e);
    }
  }
  async backupNow() {
    this.captureCurrent();
    await this.backup("manual");
    new import_obsidian.Notice("Workspaces backed up.");
  }
  /** Backup file paths, newest first. */
  async listBackups() {
    const ad = this.app.vault.adapter;
    if (!await ad.exists(this.backupDir)) return [];
    const { files } = await ad.list(this.backupDir);
    return files.filter((f) => f.endsWith(".json")).sort().reverse();
  }
  /** Replace all workspaces with a backup's (plugin settings are kept). */
  async restoreBackup(path) {
    var _a;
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
      this.unloadAll();
      this.data = Object.assign(defaultData(), parsed, { settings: this.data.settings });
      this.pruneTime();
      if (!this.current() || this.current().archived) {
        const first = (_a = this.visible()[0]) != null ? _a : this.data.workspaces[0];
        if (first.archived) delete first.archived;
        this.data.activeId = first.id;
      }
      this.touchMru(this.data.activeId);
      await this.enter(this.current());
      this.lastWritten = "";
      await this.persist();
      new import_obsidian.Notice(`Restored ${plural(this.data.workspaces.length, "workspace")} from backup.`);
    } catch (e) {
      console.error("Zen Workspaces: restore failed", e);
      new import_obsidian.Notice("Restore failed (see console). Your previous state was backed up first.");
    } finally {
      this.switching = false;
      this.snapshot = this.takeSnapshot();
      this.render();
    }
  }
  // ============================================================
  // Strip (left ribbon)
  // ============================================================
  render() {
    const ws = this.current();
    this.statusEl.setText(ws ? `\u25C6 ${ws.name}` : "");
    this.renderStrip();
  }
  renderStrip() {
    var _a, _b, _c;
    const ribbon = (_a = this.app.workspace.leftRibbon) == null ? void 0 : _a.containerEl;
    if (!ribbon) return;
    if (((_b = this.stripEl) == null ? void 0 : _b.parentElement) !== ribbon) {
      (_c = this.stripEl) == null ? void 0 : _c.remove();
      const strip2 = createDiv({ cls: "zen-ws-strip" });
      const actions = ribbon.querySelector(":scope > .side-dock-actions");
      if (actions) actions.insertAdjacentElement("afterend", strip2);
      else ribbon.appendChild(strip2);
      strip2.addEventListener("wheel", (e) => {
        e.preventDefault();
        if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
        const now = Date.now();
        if (now - this.lastWheel < WHEEL_COOLDOWN_MS) return;
        this.lastWheel = now;
        this.cycle((e.deltaY || e.deltaX) > 0 ? 1 : -1);
      }, { passive: false });
      this.stripEl = strip2;
    }
    const strip = this.stripEl;
    strip.empty();
    for (const ws of this.visible()) this.renderButton(strip, ws);
    const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add", attr: { "aria-label": "New workspace" } });
    (0, import_obsidian.setIcon)(add, "plus");
    add.onclick = () => this.createWorkspace();
  }
  renderButton(strip, ws) {
    var _a;
    const btn = strip.createDiv({ cls: "zen-ws-btn" });
    btn.toggleClass("is-active", ws.id === this.data.activeId);
    btn.toggleClass("has-color", !!((_a = ws.appearance) == null ? void 0 : _a.accent));
    tint(btn, ws);
    renderIcon(btn.createDiv({ cls: "zen-ws-btn-icon" }), ws);
    btn.onclick = () => this.switchTo(ws.id);
    btn.oncontextmenu = (e) => this.showMenu(ws, e);
    if (this.cfg.hoverCard) {
      btn.addEventListener("mouseenter", () => this.hover.show(btn, ws));
      btn.addEventListener("mouseleave", () => this.hover.scheduleHide());
    } else {
      btn.setAttr("aria-label", ws.name);
    }
    btn.draggable = true;
    btn.addEventListener("dragstart", (e) => {
      var _a2;
      this.dragWsId = ws.id;
      this.hover.hide();
      (_a2 = e.dataTransfer) == null ? void 0 : _a2.setData("text/plain", ws.name);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      btn.addClass("is-dragging");
    });
    btn.addEventListener("dragend", () => {
      this.dragWsId = null;
      strip.querySelectorAll(".zen-ws-btn").forEach((b) => b.removeClass("is-dragging", "drop-before", "drop-after", "drop-into"));
    });
    const clear = () => btn.removeClass("drop-before", "drop-after", "drop-into");
    const dropAfter = (e) => {
      const r = btn.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    };
    btn.addEventListener("dragover", (e) => {
      const kind = this.dragKind();
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      setDropEffect(e);
      clear();
      if (kind === "reorder") {
        if (this.dragWsId !== ws.id) btn.addClass(dropAfter(e) ? "drop-after" : "drop-before");
      } else if (kind === "file" || ws.id !== this.data.activeId) btn.addClass("drop-into");
    });
    btn.addEventListener("dragleave", clear);
    btn.addEventListener("drop", (e) => {
      const kind = this.dragKind();
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      clear();
      if (kind === "reorder") this.reorder(this.dragWsId, ws, dropAfter(e));
      else if (kind === "tab") this.moveLeafTo(this.draggedLeaf, ws);
      else this.openFileIn(this.draggedFile, ws);
      this.dragWsId = null;
      this.draggedLeaf = null;
      this.draggedFile = null;
    });
  }
  dragKind() {
    return this.dragWsId ? "reorder" : this.draggedLeaf ? "tab" : this.draggedFile ? "file" : null;
  }
  showMenu(ws, e) {
    this.hover.hide();
    new import_obsidian.Menu().addItem((i) => i.setTitle("Edit workspace\u2026").setIcon("pencil").onClick(() => this.editWorkspace(ws))).addItem((i) => i.setTitle("Duplicate\u2026").setIcon("copy").onClick(() => this.duplicateWorkspace(ws))).addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => this.moveWorkspace(ws, -1))).addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => this.moveWorkspace(ws, 1))).addSeparator().addItem((i) => i.setTitle("Archive").setIcon("archive").onClick(() => this.setArchived(ws, true))).addItem((i) => i.setTitle("Delete workspace").setIcon("trash").onClick(() => this.deleteWorkspace(ws))).showAtMouseEvent(e);
  }
  // ============================================================
  // Commands
  // ============================================================
  registerCommands() {
    const cmd = (id, name, callback) => this.addCommand({ id, name, callback });
    const onCurrent = (fn) => () => {
      const ws = this.current();
      if (ws) fn(ws);
    };
    cmd("switch", "Switch workspace / find open tab\u2026", () => new WorkspaceSuggest(this.app, this).open());
    cmd("recent", "Switch to last-used workspace (hold modifier for list)", () => this.recent.trigger());
    cmd("next", "Next workspace", () => this.cycle(1));
    cmd("previous", "Previous workspace", () => this.cycle(-1));
    for (let n = 1; n <= 9; n++) {
      cmd(`switch-${n}`, `Switch to workspace ${n}`, () => {
        const ws = this.visible()[n - 1];
        if (ws) this.switchTo(ws.id);
      });
    }
    cmd("new", "New workspace", () => this.createWorkspace());
    cmd("duplicate", "Duplicate current workspace", onCurrent((ws) => this.duplicateWorkspace(ws)));
    cmd("edit", "Edit current workspace", onCurrent((ws) => this.editWorkspace(ws)));
    cmd("archive", "Archive current workspace", onCurrent((ws) => this.setArchived(ws, true)));
    cmd("delete", "Delete current workspace", onCurrent((ws) => this.deleteWorkspace(ws)));
    cmd("move-tab", "Move current tab to workspace\u2026", () => new WorkspaceSuggest(this.app, this, (ws) => {
      const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
      if (leaf) this.moveLeafTo(leaf, ws);
    }).open());
    cmd("reopen-closed", "Reopen recently closed tab in this workspace\u2026", onCurrent((ws) => {
      const list = this.closedTabs(ws);
      if (list.length === 0) new import_obsidian.Notice("No recently closed tabs in this workspace.");
      else new ClosedSuggest(this.app, list, (c) => this.reopenClosed(ws, c)).open();
    }));
    cmd("close-unpinned", "Close all unpinned tabs in this workspace", () => this.closeUnpinned());
    cmd("backup-now", "Back up workspaces now", () => this.backupNow());
    cmd("restore", "Restore workspaces from backup\u2026", async () => {
      const files = await this.listBackups();
      if (files.length === 0) new import_obsidian.Notice("No backups yet.");
      else new BackupSuggest(this.app, files, (f) => this.restoreBackup(f)).open();
    });
    cmd("set-default-theme", "Use current Obsidian theme as the default for workspaces", () => this.setDefaultThemeFromCurrent());
  }
};
var HoverCard = class {
  constructor(plugin) {
    this.plugin = plugin;
    this.el = null;
    this.hideTimer = 0;
  }
  show(anchor, ws) {
    this.hide();
    if (anchor.isConnected) this.el = this.build(anchor, ws);
  }
  /** Hide after a short grace period, so the mouse can travel from the icon into the card. */
  scheduleHide() {
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), 140);
  }
  hide() {
    var _a;
    window.clearTimeout(this.hideTimer);
    (_a = this.el) == null ? void 0 : _a.remove();
    this.el = null;
  }
  build(anchor, ws) {
    const p = this.plugin;
    const el = document.body.createDiv({ cls: "zen-ws-hover" });
    tint(el, ws);
    el.addEventListener("mouseenter", () => window.clearTimeout(this.hideTimer));
    el.addEventListener("mouseleave", () => this.scheduleHide());
    const head = el.createDiv({ cls: "zen-ws-hover-head" });
    chip(head, ws);
    const text = head.createDiv();
    text.createDiv({ cls: "zen-ws-hover-name", text: ws.name });
    text.createDiv({ cls: "zen-ws-meta", text: p.summary(ws) });
    const body = el.createDiv({ cls: "zen-ws-hover-body" });
    const row = (list, icon, title, onClick) => {
      const li = list.createEl("li");
      if (icon) (0, import_obsidian.setIcon)(li.createSpan({ cls: "zen-ws-hover-icon" }), icon);
      li.createSpan({ cls: "zen-ws-hover-title", text: title });
      li.onclick = onClick;
    };
    const tabs = p.tabInfo(ws);
    if (tabs.length) {
      const ul = body.createEl("ul", { cls: "zen-ws-hover-list" });
      for (const t of tabs) row(ul, t.pinned ? "pin" : null, t.title, () => p.jumpToTab(ws, t.id));
    }
    const closed = p.closedTabs(ws).slice(0, 5);
    if (closed.length) {
      body.createDiv({ cls: "zen-ws-heading", text: "Recently closed" });
      const ul = body.createEl("ul", { cls: "zen-ws-hover-list" });
      for (const c of closed) row(ul, "rotate-ccw", c.title, () => p.reopenClosed(ws, c));
    }
    const r = anchor.getBoundingClientRect();
    el.setCssProps({
      left: `${r.right + 8}px`,
      top: `${Math.max(8, Math.min(r.top - 8, window.innerHeight - el.offsetHeight - 8))}px`
    });
    return el;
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
    this.end = () => {
      var _a;
      if (!this.active) return;
      this.active = false;
      window.clearTimeout(this.showTimer);
      window.removeEventListener("keyup", this.onKeyUp, true);
      window.removeEventListener("keydown", this.onKeyDown, true);
      window.removeEventListener("blur", this.end);
      (_a = this.el) == null ? void 0 : _a.remove();
      this.el = null;
    };
    this.onKeyUp = (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const ws = this.list[this.idx];
      this.end();
      if (ws) this.plugin.switchTo(ws.id);
    };
    this.onKeyDown = (e) => {
      const action = {
        Escape: this.end,
        ArrowDown: () => this.move(1),
        ArrowUp: () => this.move(-1),
        Enter: () => {
          const ws = this.list[this.idx];
          this.end();
          if (ws) this.plugin.switchTo(ws.id);
        }
      }[e.key];
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    };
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
    window.addEventListener("blur", this.end);
    this.showTimer = window.setTimeout(() => this.render(), 180);
  }
  move(d) {
    this.idx = (this.idx + d + this.list.length) % this.list.length;
    this.render();
  }
  render() {
    var _a;
    window.clearTimeout(this.showTimer);
    (_a = this.el) != null ? _a : this.el = document.body.createDiv({ cls: "zen-ws-recent" });
    const el = this.el;
    el.empty();
    el.createDiv({ cls: "zen-ws-heading", text: "Recent workspaces" });
    this.list.forEach((ws, i) => {
      const row = el.createDiv({ cls: "zen-ws-recent-row" });
      row.toggleClass("is-selected", i === this.idx);
      tint(row, ws);
      chip(row, ws);
      row.createDiv({ cls: "zen-ws-recent-name", text: ws.name });
      if (i === 0) row.createDiv({ cls: "zen-ws-meta", text: "current" });
      row.onclick = () => {
        this.end();
        this.plugin.switchTo(ws.id);
      };
    });
  }
};
var WorkspaceSuggest = class extends import_obsidian.SuggestModal {
  constructor(app, plugin, onPick) {
    super(app);
    this.plugin = plugin;
    this.onPick = onPick;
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
      if (this.onPick) continue;
      for (const tab of this.plugin.tabInfo(ws)) {
        const t = tab.type !== "empty" ? match(tab.title) : null;
        if (t) scored.push({ item: { kind: "tab", ws, tab }, score: t.score });
      }
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, 50).map((s) => s.item);
  }
  renderSuggestion(item, el) {
    const { ws } = item;
    el.addClass("zen-ws-suggestion");
    tint(el, ws);
    chip(el, ws);
    const body = el.createDiv({ cls: "zen-ws-suggestion-body" });
    if (item.kind === "ws") {
      body.createDiv({ text: ws.name });
      body.createDiv({ cls: "zen-ws-meta", text: this.plugin.summary(ws) });
      const n = this.plugin.visible().indexOf(ws) + 1;
      if (n <= 9) el.createEl("kbd", { cls: "zen-ws-meta", text: String(n) });
    } else {
      body.createDiv({ text: item.tab.title });
      body.createDiv({ cls: "zen-ws-meta", text: `Open tab in ${ws.name}` });
    }
  }
  onChooseSuggestion(item) {
    if (item.kind === "tab") this.plugin.jumpToTab(item.ws, item.tab.id);
    else if (this.onPick) this.onPick(item.ws);
    else this.plugin.switchTo(item.ws.id);
  }
};
var ListSuggest = class extends import_obsidian.SuggestModal {
  constructor(app, placeholder, items, label, sub, onPick) {
    super(app);
    this.items = items;
    this.label = label;
    this.sub = sub;
    this.onPick = onPick;
    this.setPlaceholder(placeholder);
  }
  getSuggestions(q) {
    const s = q.toLowerCase();
    return this.items.filter((t) => this.label(t).toLowerCase().includes(s));
  }
  renderSuggestion(t, el) {
    el.createDiv({ text: this.label(t) });
    if (this.sub) el.createDiv({ cls: "zen-ws-meta", text: this.sub(t) });
  }
  onChooseSuggestion(t) {
    this.onPick(t);
  }
};
var BackupSuggest = class extends ListSuggest {
  constructor(app, files, onPick) {
    super(app, "Pick a backup to restore (your current state is backed up first)\u2026", files, backupLabel, null, onPick);
  }
};
var ClosedSuggest = class extends ListSuggest {
  constructor(app, items, onPick) {
    super(app, "Reopen a recently closed tab\u2026", items, (c) => c.title, (c) => ago(c.at), onPick);
  }
};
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
var USE_DEFAULT = "__default__";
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
    this.allIcons = (0, import_obsidian.getIconIds)().filter((id) => id.startsWith("lucide-"));
    this.form = { name: init.name, icon: init.icon, appearance: { ...init.appearance } };
  }
  onOpen() {
    this.modalEl.addClass("zen-ws-edit");
    this.titleEl.setText(this.heading);
    const c = this.contentEl;
    const ap = this.form.appearance;
    this.previewEl = c.createDiv({ cls: "zen-ws-preview" });
    new import_obsidian.Setting(c).setName("Name").addText((t) => {
      t.setPlaceholder("e.g. Study").setValue(this.form.name).onChange((v) => {
        this.form.name = v;
        this.updatePreview();
      });
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.submit();
      });
      window.setTimeout(() => {
        t.inputEl.focus();
        t.inputEl.select();
      }, 0);
    });
    new import_obsidian.Setting(c).setName("Icon").setDesc("Pick one below, or type an emoji. Clear it to show initials.").addText((t) => {
      this.iconInput = t.inputEl;
      t.inputEl.addClass("zen-ws-icon-text");
      t.setPlaceholder("emoji or icon").setValue(stripLucide(this.form.icon)).onChange((v) => {
        this.form.icon = v.trim();
        this.updatePreview();
        this.renderGrid();
      });
    }).addExtraButton((b) => b.setIcon("x").setTooltip("Use initials").onClick(() => this.setIcon("")));
    const search = c.createEl("input", { cls: "zen-ws-icon-search", attr: { type: "search", placeholder: `Search ${this.allIcons.length} icons\u2026` } });
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      this.renderGrid();
    });
    this.gridEl = c.createDiv({ cls: "zen-ws-icon-grid" });
    new import_obsidian.Setting(c).setName("Color").setDesc("Tints the workspace icon and (if enabled in settings) Obsidian's accent.");
    this.swatchesEl = c.createDiv({ cls: "zen-ws-swatches" });
    const def = this.plugin.data.defaultAppearance;
    new import_obsidian.Setting(c).setName("Theme").setDesc("Switches when you enter this workspace.").addDropdown((d) => {
      var _a;
      const themes = this.plugin.installedThemes();
      d.addOption(USE_DEFAULT, `Use default (${(def == null ? void 0 : def.theme) || "Obsidian default"})`);
      d.addOption("", "Obsidian default");
      for (const t of themes) d.addOption(t, t);
      if (ap.theme && !themes.includes(ap.theme)) d.addOption(ap.theme, `${ap.theme} (not installed)`);
      d.setValue((_a = ap.theme) != null ? _a : USE_DEFAULT).onChange((v) => ap.theme = v === USE_DEFAULT ? void 0 : v);
    });
    new import_obsidian.Setting(c).setName("Light / dark").addDropdown((d) => {
      var _a;
      return d.addOption("", `Use default (${(def == null ? void 0 : def.mode) === "moonstone" ? "light" : "dark"})`).addOption("obsidian", "Dark").addOption("moonstone", "Light").setValue((_a = ap.mode) != null ? _a : "").onChange((v) => ap.mode = v || void 0);
    });
    new import_obsidian.Setting(c).addButton((b) => b.setButtonText("Cancel").onClick(() => this.close())).addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()));
    this.renderGrid();
    this.renderSwatches();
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
    const { theme, mode, accent } = this.form.appearance;
    const appearance = {};
    if (theme !== void 0) appearance.theme = theme;
    if (mode) appearance.mode = mode;
    if (accent) appearance.accent = accent;
    this.done = true;
    this.resolve({ name: this.form.name.trim(), icon: this.form.icon.trim(), appearance });
    this.close();
  }
  setIcon(icon) {
    this.form.icon = icon;
    this.iconInput.value = stripLucide(icon);
    this.updatePreview();
    this.renderGrid();
  }
  setColor(accent) {
    this.form.appearance.accent = accent;
    this.renderSwatches();
    this.updatePreview();
  }
  updatePreview() {
    const ws = { name: this.form.name.trim() || "Workspace", icon: this.form.icon, appearance: this.form.appearance };
    const el = this.previewEl;
    el.empty();
    tint(el, ws);
    chip(el, ws, "mod-large");
    el.createDiv({ cls: "zen-ws-preview-name", text: ws.name });
  }
  renderGrid() {
    const grid = this.gridEl;
    grid.empty();
    const ids = this.query ? this.allIcons.filter((id) => id.includes(this.query)) : POPULAR_ICONS.map((n) => `lucide-${n}`).filter((id) => this.allIcons.includes(id));
    const selected = stripLucide(this.form.icon);
    for (const id of ids.slice(0, 120)) {
      const cell = grid.createDiv({ cls: "zen-ws-icon-cell", attr: { "aria-label": stripLucide(id) } });
      (0, import_obsidian.setIcon)(cell, id);
      cell.toggleClass("is-selected", stripLucide(id) === selected);
      cell.onclick = () => this.setIcon(id);
    }
    if (ids.length === 0) grid.createDiv({ cls: "zen-ws-icon-empty", text: "No icons match." });
    else if (ids.length > 120) grid.createDiv({ cls: "zen-ws-icon-empty", text: `+${ids.length - 120} more, keep typing\u2026` });
  }
  renderSwatches() {
    var _a;
    const el = this.swatchesEl;
    el.empty();
    const current = (_a = this.form.appearance.accent) == null ? void 0 : _a.toLowerCase();
    const none = el.createDiv({ cls: "zen-ws-swatch mod-none", attr: { "aria-label": "No color" } });
    (0, import_obsidian.setIcon)(none, "ban");
    none.toggleClass("is-selected", !current);
    none.onclick = () => this.setColor(void 0);
    for (const c of PRESET_COLORS) {
      const s = el.createDiv({ cls: "zen-ws-swatch", attr: { "aria-label": c } });
      s.setCssProps({ "--ws-color": c });
      s.toggleClass("is-selected", current === c);
      s.onclick = () => this.setColor(c);
    }
    const isCustom = !!current && !PRESET_COLORS.includes(current);
    const custom = el.createEl("label", { cls: "zen-ws-swatch mod-custom", attr: { "aria-label": "Custom color" } });
    if (isCustom) {
      custom.addClass("is-selected");
      custom.setCssProps({ "--ws-color": current });
    } else (0, import_obsidian.setIcon)(custom, "pipette");
    const input = custom.createEl("input", { attr: { type: "color" } });
    input.value = current || "#7c3aed";
    input.addEventListener("change", () => this.setColor(input.value));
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
    const then = (fn) => async () => {
      await fn();
      this.display();
    };
    const wsRow = (ws) => {
      const row = new import_obsidian.Setting(c).setName(ws.name).setDesc(p.summary(ws));
      tint(row.settingEl, ws);
      row.settingEl.prepend(chip(createDiv(), ws));
      return row;
    };
    const toggle = (name, desc, key) => new import_obsidian.Setting(c).setName(name).setDesc(desc).addToggle((t) => t.setValue(s[key]).onChange(async (v) => {
      s[key] = v;
      await p.persist();
      p.refresh();
    }));
    new import_obsidian.Setting(c).setName("Workspaces").setHeading();
    const vis = p.visible();
    vis.forEach((ws, i) => wsRow(ws).addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(then(() => p.moveWorkspace(ws, -1)))).addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === vis.length - 1).onClick(then(() => p.moveWorkspace(ws, 1)))).addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(then(() => p.editWorkspace(ws)))).addExtraButton((b) => b.setIcon("copy").setTooltip("Duplicate").onClick(then(() => p.duplicateWorkspace(ws)))).addExtraButton((b) => b.setIcon("archive").setTooltip("Archive").onClick(then(() => p.setArchived(ws, true)))).addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(then(() => p.deleteWorkspace(ws)))));
    new import_obsidian.Setting(c).addButton((b) => b.setButtonText("New workspace").setCta().onClick(then(() => p.createWorkspace(false))));
    const archived = p.data.workspaces.filter((w) => w.archived);
    if (archived.length) {
      new import_obsidian.Setting(c).setName("Archived").setHeading();
      for (const ws of archived) {
        wsRow(ws).addButton((b) => b.setButtonText("Unarchive").onClick(then(() => p.setArchived(ws, false)))).addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(then(() => p.deleteWorkspace(ws))));
      }
    }
    new import_obsidian.Setting(c).setName("Switching").setHeading();
    toggle("Hover card", "Show a workspace's tabs when you hover its icon. Click a tab to jump straight to it.", "hoverCard");
    toggle("Duplicate tab warning", "Warn when you open a note that's already open in another workspace.", "duplicateWarning");
    toggle("Show name on switch", "Briefly flash the workspace name in the middle of the screen.", "flashName");
    toggle("Switch animation", "A quick slide/fade of the tab area so switching reads as moving.", "animate");
    toggle("Per-workspace sidebars", "Each workspace remembers which sidebar panels are showing, whether the sidebars are collapsed, and their width.", "perWorkspaceSidebars");
    new import_obsidian.Setting(c).setName("Keep workspaces loaded").setDesc("How many recently used workspaces stay loaded in the background, so switching back is instant and keeps undo history. Higher uses more memory. 0 = reload tabs on every switch.").addSlider((sl) => sl.setLimits(0, 8, 1).setValue(s.keepLoaded).setDynamicTooltip().onChange(async (v) => {
      s.keepLoaded = v;
      p.trimCache();
      await p.persist();
    }));
    new import_obsidian.Setting(c).setName("Appearance").setHeading();
    toggle("Use workspace color as accent", "Also recolor Obsidian's accent (links, buttons, checkboxes).", "colorAsAccent");
    const def = p.data.defaultAppearance;
    new import_obsidian.Setting(c).setName("Default theme").setDesc(`Workspaces without their own theme use: ${(def == null ? void 0 : def.theme) || "Obsidian default"} (${(def == null ? void 0 : def.mode) === "moonstone" ? "light" : "dark"}).`).addButton((b) => b.setButtonText("Use current theme").onClick(then(() => p.setDefaultThemeFromCurrent())));
    new import_obsidian.Setting(c).setName("Time").setHeading();
    toggle("Track time per workspace", "Counts active time (Obsidian focused, not idle for 3+ min). Shown in the hover card, switcher and here.", "trackTime");
    new import_obsidian.Setting(c).setName("Backups").setHeading();
    new import_obsidian.Setting(c).setName("Automatic backups").setDesc(`Taken on startup, every 30 min while you work, and before deleting or restoring. The newest ${BACKUPS_KEPT} are kept.`).addButton((b) => b.setButtonText("Back up now").onClick(then(() => p.backupNow())));
    const list = c.createDiv();
    p.listBackups().then((files) => {
      if (!list.isConnected) return;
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
          if (ok) await then(() => p.restoreBackup(f))();
        }));
      }
      if (files.length > 10) {
        list.createDiv({ cls: "setting-item-description", text: `\u2026and ${files.length - 10} older (use the "Restore workspaces from backup\u2026" command).` });
      }
    });
  }
};
function rid() {
  return Math.random().toString(36).slice(2, 10);
}
function blankLeaf(id = rid()) {
  return { id, type: "leaf", state: { type: "empty", state: {} } };
}
function emptyMain() {
  const leaf = blankLeaf();
  return {
    main: { id: rid(), type: "split", direction: "vertical", children: [{ id: rid(), type: "tabs", children: [leaf] }] },
    active: leaf.id
  };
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
  if (node.type === "leaf") cb(node);
  else for (const c of (_a = node.children) != null ? _a : []) eachLeaf(c, cb);
}
function selectInLayout(node, leafId) {
  var _a;
  if (!node) return;
  if (node.type === "tabs") {
    const i = node.children.findIndex((c) => c.id === leafId);
    if (i >= 0) node.currentTab = i;
  }
  for (const c of (_a = node.children) != null ? _a : []) selectInLayout(c, leafId);
}
function removeLeaves(ws, pred) {
  var _a;
  let removed = false;
  const walk = (n) => {
    var _a2, _b;
    if (!n) return;
    if (n.type !== "tabs") {
      for (const c of (_a2 = n.children) != null ? _a2 : []) walk(c);
      return;
    }
    const before = n.children.length;
    n.children = n.children.filter((c) => !(c.type === "leaf" && pred(c)));
    if (n.children.length === before) return;
    removed = true;
    if (n.children.length === 0) n.children.push(blankLeaf());
    n.currentTab = Math.min((_b = n.currentTab) != null ? _b : 0, n.children.length - 1);
  };
  walk(ws.main);
  if (removed) {
    const ids = [];
    eachLeaf(ws.main, (l) => ids.push(l.id));
    if (!ws.active || !ids.includes(ws.active)) ws.active = (_a = ids[0]) != null ? _a : null;
  }
  return removed;
}
function cloneWithNewIds(node) {
  const ids = /* @__PURE__ */ new Map();
  const copy = structuredClone(node);
  const walk = (n) => {
    var _a;
    if (typeof (n == null ? void 0 : n.id) === "string" && n.type) {
      const nid = rid();
      ids.set(n.id, nid);
      n.id = nid;
    }
    for (const c of (_a = n == null ? void 0 : n.children) != null ? _a : []) walk(c);
  };
  walk(copy);
  return { node: copy, ids };
}
function tabGroups(split) {
  var _a;
  return ((_a = split == null ? void 0 : split.children) != null ? _a : []).filter((g) => Array.isArray(g.children));
}
function sideState(split) {
  if (!split) return void 0;
  return {
    collapsed: !!split.collapsed,
    size: typeof split.size === "number" ? split.size : void 0,
    active: tabGroups(split).map((g) => {
      var _a, _b, _c, _d, _e;
      return (_e = (_d = (_c = (_b = (_a = g.children) == null ? void 0 : _a[g.currentTab]) == null ? void 0 : _b.view) == null ? void 0 : _c.getViewType) == null ? void 0 : _d.call(_c)) != null ? _e : null;
    })
  };
}
function applySideState(split, st) {
  var _a, _b, _c;
  if (!split || !st) return;
  const groups = tabGroups(split);
  st.active.forEach((type, i) => {
    var _a2;
    const g = groups[i];
    if (!g || !type) return;
    const idx = g.children.findIndex((l) => {
      var _a3, _b2;
      return ((_b2 = (_a3 = l.view) == null ? void 0 : _a3.getViewType) == null ? void 0 : _b2.call(_a3)) === type;
    });
    if (idx < 0 || idx === g.currentTab) return;
    if (typeof g.selectTab === "function") g.selectTab(g.children[idx]);
    else (_a2 = g.selectTabIndex) == null ? void 0 : _a2.call(g, idx);
  });
  if (st.size && typeof split.setSize === "function" && Math.abs(((_a = split.size) != null ? _a : 0) - st.size) > 1) split.setSize(st.size);
  if (st.collapsed !== !!split.collapsed) {
    if (st.collapsed) (_b = split.collapse) == null ? void 0 : _b.call(split);
    else (_c = split.expand) == null ? void 0 : _c.call(split);
  }
}
function leavesUnder(node, out = []) {
  var _a;
  if (node instanceof import_obsidian.WorkspaceLeaf) out.push(node);
  else for (const c of (_a = node == null ? void 0 : node.children) != null ? _a : []) leavesUnder(c, out);
  return out;
}
async function unloadRoot(root) {
  var _a, _b, _c, _d;
  try {
    await Promise.all(leavesUnder(root).map((l) => {
      var _a2;
      return Promise.resolve((_a2 = l.open) == null ? void 0 : _a2.call(l, null)).catch(() => {
      });
    }));
    (_b = (_a = root.component) == null ? void 0 : _a.unload) == null ? void 0 : _b.call(_a);
  } catch (e) {
    console.error("Zen Workspaces: couldn't unload background workspace", e);
  }
  (_d = (_c = root.containerEl) == null ? void 0 : _c.remove) == null ? void 0 : _d.call(_c);
}
function setEState(leaf, s) {
  const apply = () => {
    try {
      leaf.setEphemeralState(s);
    } catch (e) {
    }
  };
  window.requestAnimationFrame(apply);
  window.setTimeout(apply, 150);
}
function setDropEffect(e) {
  if (!e.dataTransfer) return;
  const allowed = e.dataTransfer.effectAllowed.toLowerCase();
  e.dataTransfer.dropEffect = /move|all|uninitialized/.test(allowed) ? "move" : allowed.includes("copy") ? "copy" : "link";
}
function tint(el, ws) {
  var _a, _b;
  el.setCssProps({ "--ws-color": (_b = (_a = ws.appearance) == null ? void 0 : _a.accent) != null ? _b : "" });
}
function chip(parent, ws, cls = "") {
  const el = parent.createDiv({ cls: `zen-ws-chip ${cls}`.trim() });
  renderIcon(el, ws);
  return el;
}
function renderIcon(el, ws) {
  el.empty();
  if (ws.icon) {
    (0, import_obsidian.setIcon)(el, ws.icon);
    if (!el.querySelector("svg")) el.setText(ws.icon);
    return;
  }
  el.setText(ws.name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "?");
}
function leafTitle(leaf) {
  var _a, _b, _c;
  const s = (_a = leaf.state) != null ? _a : {};
  if (s.title) return s.title;
  if ((_b = s.state) == null ? void 0 : _b.file) return basename(s.state.file);
  return s.type === "empty" ? "New tab" : (_c = s.type) != null ? _c : "Tab";
}
var basename = (path) => path.split("/").pop().replace(/\.md$/, "");
var stripLucide = (id) => id.replace(/^lucide-/, "");
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
var pad = (n) => String(n).padStart(2, "0");
var dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function timestamp() {
  const d = /* @__PURE__ */ new Date();
  return `${dayKey(d)}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
function fmtDur(sec) {
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
function ago(at) {
  const mins = Math.round((Date.now() - at) / 6e4);
  return mins < 1 ? "just now" : `${fmtDur(mins * 60)} ago`;
}
function backupLabel(f) {
  const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)_(.+)\.json$/.exec(f);
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} \xB7 ${m[5]}` : f.split("/").pop();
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
    h = (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}
