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
  stripLocation: "ribbon",
  hoverCard: true,
  flashName: true,
  animate: true,
  tintTabs: true,
  colorAsAccent: true
};
var defaultData = () => ({ workspaces: [], activeId: null, settings: { ...DEFAULT_SETTINGS } });
var BACKUP_EVERY_MS = 30 * 60 * 1e3;
var BACKUPS_KEPT = 30;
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
    this.lastBackup = 0;
    this.dragWsId = null;
    this.draggedLeaf = null;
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
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("zen-ws-status", "mod-clickable");
    this.statusEl.onclick = () => new WorkspaceSuggest(this.app, this).open();
    this.addSettingTab(new ZenSettingTab(this.app, this));
    this.app.workspace.onLayoutReady(async () => {
      if (!this.data.defaultAppearance) this.data.defaultAppearance = this.readAppearance();
      if (this.data.workspaces.length === 0) {
        const ws = this.makeWorkspace("Main");
        this.data.workspaces.push(ws);
        this.data.activeId = ws.id;
        this.captureCurrent();
      }
      if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
      await this.backup("startup");
      await this.persist();
      this.applyAppearance(this.current());
      this.render();
      this.registerEvent(
        this.app.workspace.on("layout-change", () => {
          var _a2;
          if (!((_a2 = this.stripEl) == null ? void 0 : _a2.isConnected)) this.render();
          this.autoSave();
        })
      );
      this.registerEvent(this.app.workspace.on("quit", () => this.captureCurrent()));
      this.registerInterval(window.setInterval(() => {
        var _a2;
        if (!((_a2 = this.stripEl) == null ? void 0 : _a2.isConnected)) this.render();
      }, 2e3));
    });
    this.registerDomEvent(document, "dragstart", (e) => {
      var _a2, _b;
      this.draggedLeaf = null;
      const header = (_b = (_a2 = e.target) == null ? void 0 : _a2.closest) == null ? void 0 : _b.call(_a2, ".workspace-tab-header");
      if (!header) return;
      this.app.workspace.iterateRootLeaves((l) => {
        if (l.tabHeaderEl === header) this.draggedLeaf = l;
      });
    }, { capture: true });
    this.registerDomEvent(document, "dragend", () => {
      this.draggedLeaf = null;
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
    this.hover.hide();
    document.body.removeClass("zen-ws-tint", "zen-ws-has-color");
  }
  // ---------- core ----------
  current() {
    return this.data.workspaces.find((w) => w.id === this.data.activeId);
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
  }
  async persist() {
    await this.saveData(this.data);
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
  async switchTo(id) {
    if (this.switching || id === this.data.activeId) return;
    const target = this.data.workspaces.find((w) => w.id === id);
    if (!target) return;
    const list = this.data.workspaces;
    const dir = list.indexOf(target) > list.findIndex((w) => w.id === this.data.activeId) ? 1 : -1;
    this.switching = true;
    this.autoSave.cancel();
    this.hover.hide();
    try {
      this.captureCurrent();
      this.data.activeId = id;
      this.render();
      this.applyAppearance(target);
      await this.applyLayout(target);
      if (this.cfg.animate) this.animateMain(dir);
      if (this.cfg.flashName) this.flash(target);
      await this.persist();
    } catch (e) {
      console.error("Zen Workspaces: switch failed", e);
      new import_obsidian.Notice("Zen Workspaces: couldn't switch workspace (see console).");
    } finally {
      this.switching = false;
      this.render();
    }
  }
  cycle(dir) {
    const list = this.data.workspaces;
    if (list.length < 2) return;
    const i = list.findIndex((w) => w.id === this.data.activeId);
    this.switchTo(list[(i + dir + list.length) % list.length].id);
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
  async deleteWorkspace(ws, ask = true) {
    if (this.data.workspaces.length < 2) {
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
    if (ws.id === this.data.activeId) {
      const other = this.data.workspaces.find((w) => w.id !== ws.id);
      await this.switchTo(other.id);
    }
    this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
    await this.persist();
    this.render();
    return true;
  }
  async moveWorkspace(ws, dir) {
    const list = this.data.workspaces;
    const i = list.indexOf(ws);
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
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
  /** Add a tab (view state) to another workspace's saved layout. */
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
  }
  async moveLeafTo(leaf, target) {
    if (target.id === this.data.activeId) return;
    try {
      this.addStateTo(target, leaf.getViewState());
    } catch (e) {
      new import_obsidian.Notice("Couldn't find a tab group in that workspace.");
      return;
    }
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
  /** Tab count + titles for a workspace (live for the current one). */
  tabInfo(ws) {
    const main = ws.id === this.data.activeId ? this.app.workspace.getLayout().main : ws.main;
    const leaves = [];
    const walk = (n) => {
      var _a;
      if (!n) return;
      if (n.type === "leaf") leaves.push(n);
      for (const c of (_a = n.children) != null ? _a : []) walk(c);
    };
    walk(main);
    return { count: leaves.length, titles: leaves.map(leafTitle) };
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
    document.body.toggleClass("zen-ws-tint", this.cfg.tintTabs);
    document.body.toggleClass("zen-ws-has-color", !!hsl);
    if (!hsl) {
      (_a = this.colorStyleEl) == null ? void 0 : _a.remove();
      this.colorStyleEl = null;
      return;
    }
    if (!this.colorStyleEl) this.colorStyleEl = document.head.createEl("style", { attr: { id: "zen-ws-color" } });
    const [h, s, l] = hsl;
    let css = `body { --zen-ws-color: ${hex}; }`;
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
    try {
      this.data = Object.assign(defaultData(), parsed, { settings: this.data.settings });
      if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
      const ws = this.current();
      this.applyAppearance(ws);
      await this.applyLayout(ws);
      await this.saveData(this.data);
      new import_obsidian.Notice(`Restored ${this.data.workspaces.length} workspace(s) from backup.`);
    } catch (e) {
      console.error("Zen Workspaces: restore failed", e);
      new import_obsidian.Notice("Restore failed (see console). Your previous state was backed up first.");
    } finally {
      this.switching = false;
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
    if (this.cfg.stripLocation === "ribbon" && ribbonOn) {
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
    for (const ws of this.data.workspaces) this.renderButton(strip, ws, vertical);
    const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add" });
    add.setAttr("aria-label", "New workspace");
    (0, import_obsidian.setIcon)(add, "plus");
    add.onclick = () => this.createWorkspace();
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
      this.hover.hide();
      const menu = new import_obsidian.Menu();
      menu.addItem((i) => i.setTitle("Edit workspace\u2026").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
      menu.addItem((i) => i.setTitle(vertical ? "Move up" : "Move left").setIcon(vertical ? "arrow-up" : "arrow-left").onClick(() => this.moveWorkspace(ws, -1)));
      menu.addItem((i) => i.setTitle(vertical ? "Move down" : "Move right").setIcon(vertical ? "arrow-down" : "arrow-right").onClick(() => this.moveWorkspace(ws, 1)));
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Delete workspace").setIcon("trash").onClick(() => this.deleteWorkspace(ws)));
      menu.showAtMouseEvent(e);
    };
    if (this.cfg.hoverCard) {
      btn.addEventListener("mouseenter", () => this.hover.show(btn, ws, vertical));
      btn.addEventListener("mouseleave", () => this.hover.hide());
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
    btn.addEventListener("dragover", (e) => {
      const kind = this.dragKind();
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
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
      var _a2, _b;
      const kind = this.dragKind();
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      clear();
      if (kind === "reorder" && this.dragWsId) this.reorder(this.dragWsId, ws, this.dropAfter(e, btn, vertical));
      else if (kind === "tab" && this.draggedLeaf) this.moveLeafTo(this.draggedLeaf, ws);
      else if (kind === "file") {
        const file = (_b = (_a2 = this.app.dragManager) == null ? void 0 : _a2.draggable) == null ? void 0 : _b.file;
        if (file instanceof import_obsidian.TFile) this.openFileIn(file, ws);
      }
      this.dragWsId = null;
      this.draggedLeaf = null;
    });
  }
  dragKind() {
    var _a;
    if (this.dragWsId) return "reorder";
    if (this.draggedLeaf) return "tab";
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
    this.addCommand({ id: "switch", name: "Switch workspace\u2026", callback: () => new WorkspaceSuggest(this.app, this).open() });
    this.addCommand({ id: "next", name: "Next workspace", callback: () => this.cycle(1) });
    this.addCommand({ id: "previous", name: "Previous workspace", callback: () => this.cycle(-1) });
    this.addCommand({ id: "new", name: "New workspace", callback: () => this.createWorkspace() });
    this.addCommand({
      id: "edit",
      name: "Edit current workspace (name / icon / color / theme)",
      callback: () => {
        const ws = this.current();
        if (ws) this.editWorkspace(ws);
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
          const ws = this.data.workspaces[n - 1];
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
    this.timer = 0;
  }
  show(anchor, ws, vertical) {
    this.hide();
    this.timer = window.setTimeout(() => this.open(anchor, ws, vertical), 300);
  }
  hide() {
    var _a;
    window.clearTimeout(this.timer);
    (_a = this.el) == null ? void 0 : _a.remove();
    this.el = null;
  }
  open(anchor, ws, vertical) {
    var _a;
    if (!anchor.isConnected) return;
    const { count, titles } = this.plugin.tabInfo(ws);
    const el = document.body.createDiv({ cls: "zen-ws-hover" });
    if ((_a = ws.appearance) == null ? void 0 : _a.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
    const head = el.createDiv({ cls: "zen-ws-hover-head" });
    const chip = head.createDiv({ cls: "zen-ws-chip" });
    renderIcon(chip, ws);
    const text = head.createDiv();
    text.createDiv({ cls: "zen-ws-hover-name", text: ws.name });
    const cur = ws.id === this.plugin.data.activeId;
    text.createDiv({ cls: "zen-ws-hover-meta", text: `${count} tab${count === 1 ? "" : "s"}${cur ? " \xB7 current" : ""}` });
    if (titles.length) {
      const ul = el.createEl("ul", { cls: "zen-ws-hover-tabs" });
      for (const t of titles.slice(0, 6)) ul.createEl("li", { text: t });
      if (titles.length > 6) ul.createEl("li", { cls: "zen-ws-hover-more", text: `+${titles.length - 6} more` });
    }
    const r = anchor.getBoundingClientRect();
    if (vertical) {
      el.style.left = `${r.right + 10}px`;
      el.style.top = `${Math.min(r.top, window.innerHeight - el.offsetHeight - 8)}px`;
    } else {
      el.style.left = `${Math.max(8, r.left)}px`;
      el.style.top = `${r.top - el.offsetHeight - 10}px`;
    }
    this.el = el;
  }
};
function emptyMain() {
  const leafId = rid();
  return {
    main: {
      id: rid(),
      type: "split",
      direction: "vertical",
      children: [
        { id: rid(), type: "tabs", children: [{ id: leafId, type: "leaf", state: { type: "empty", state: {} } }] }
      ]
    },
    active: leafId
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
function leafTitle(leaf) {
  var _a, _b, _c;
  const s = (_a = leaf.state) != null ? _a : {};
  if (s.title) return s.title;
  const file = (_b = s.state) == null ? void 0 : _b.file;
  if (file) return file.split("/").pop().replace(/\.md$/, "");
  if (s.type === "empty") return "New tab";
  return (_c = s.type) != null ? _c : "Tab";
}
function timestamp() {
  const d = /* @__PURE__ */ new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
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
  const initials = ws.name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
  el.setText(initials || "?");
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
    this.setPlaceholder(onPick ? "Move tab to workspace\u2026" : "Switch to workspace\u2026");
    this.setInstructions([
      { command: "1\u20139", purpose: "jump" },
      { command: "\u21B5", purpose: onPick ? "move here" : "switch" },
      { command: "esc", purpose: "close" }
    ]);
    this.inputEl.addEventListener("keydown", (e) => {
      if (!/^[1-9]$/.test(e.key) || this.inputEl.value !== "") return;
      const ws = this.plugin.data.workspaces[Number(e.key) - 1];
      if (!ws) return;
      e.preventDefault();
      this.close();
      this.onChooseSuggestion(ws);
    });
  }
  getSuggestions(q) {
    const s = q.toLowerCase();
    return this.plugin.data.workspaces.filter((w) => w.name.toLowerCase().includes(s));
  }
  renderSuggestion(ws, el) {
    var _a;
    el.addClass("zen-ws-suggestion");
    if ((_a = ws.appearance) == null ? void 0 : _a.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
    renderIcon(el.createDiv({ cls: "zen-ws-chip" }), ws);
    const body = el.createDiv({ cls: "zen-ws-suggestion-body" });
    body.createDiv({ cls: "zen-ws-suggestion-name", text: ws.name });
    const { count } = this.plugin.tabInfo(ws);
    const cur = ws.id === this.plugin.data.activeId;
    body.createDiv({ cls: "zen-ws-suggestion-meta", text: `${count} tab${count === 1 ? "" : "s"}${cur ? " \xB7 current" : ""}` });
    const idx = this.plugin.data.workspaces.indexOf(ws);
    if (idx < 9) el.createEl("kbd", { cls: "zen-ws-suggestion-key", text: String(idx + 1) });
  }
  onChooseSuggestion(ws) {
    if (this.onPick) this.onPick(ws);
    else this.plugin.switchTo(ws.id);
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
      setTimeout(() => t.inputEl.focus(), 0);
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
    new import_obsidian.Setting(c).setName("Color").setDesc("Tints the icon and tab bar, and (if enabled in settings) Obsidian's accent.");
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
    new import_obsidian.Setting(c).setName("Workspaces").setHeading();
    p.data.workspaces.forEach((ws, i) => {
      var _a;
      const { count } = p.tabInfo(ws);
      const cur = ws.id === p.data.activeId;
      const row = new import_obsidian.Setting(c).setName(ws.name).setDesc(`${count} tab${count === 1 ? "" : "s"}${cur ? " \xB7 current" : ""}`);
      const chip = createDiv({ cls: "zen-ws-chip" });
      if ((_a = ws.appearance) == null ? void 0 : _a.accent) chip.style.setProperty("--ws-color", ws.appearance.accent);
      renderIcon(chip, ws);
      row.settingEl.prepend(chip);
      row.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(async () => {
        await p.moveWorkspace(ws, -1);
        this.display();
      })).addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === p.data.workspaces.length - 1).onClick(async () => {
        await p.moveWorkspace(ws, 1);
        this.display();
      })).addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(async () => {
        await p.editWorkspace(ws);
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
    const toggle = (name, desc, key) => new import_obsidian.Setting(c).setName(name).setDesc(desc).addToggle(
      (t) => t.setValue(s[key]).onChange(async (v) => {
        s[key] = v;
        await p.persist();
        p.refresh();
      })
    );
    new import_obsidian.Setting(c).setName("Switcher").setHeading();
    new import_obsidian.Setting(c).setName("Location").setDesc("Where the workspace icons live.").addDropdown((d) => d.addOption("ribbon", "Left ribbon (vertical)").addOption("sidebar", "Bottom of left sidebar").setValue(s.stripLocation).onChange(async (v) => {
      s.stripLocation = v;
      await p.persist();
      p.refresh();
    }));
    toggle("Hover card", "Show a workspace's tabs when you hover its icon.", "hoverCard");
    new import_obsidian.Setting(c).setName("Switching").setHeading();
    toggle("Show name on switch", "Briefly flash the workspace name in the middle of the screen.", "flashName");
    toggle("Switch animation", "A quick slide/fade of the tab area so switching reads as moving.", "animate");
    new import_obsidian.Setting(c).setName("Color & theme").setHeading();
    toggle("Tint tab bar", "Color the tab bar with the current workspace's color.", "tintTabs");
    toggle("Use workspace color as accent", "Also recolor Obsidian's accent (links, buttons, checkboxes).", "colorAsAccent");
    const def = p.data.defaultAppearance;
    new import_obsidian.Setting(c).setName("Default theme").setDesc(`Workspaces without their own theme use: ${(def == null ? void 0 : def.theme) || "Obsidian default"} (${(def == null ? void 0 : def.mode) === "moonstone" ? "light" : "dark"}).`).addButton((b) => b.setButtonText("Use current theme").onClick(async () => {
      await p.setDefaultThemeFromCurrent();
      this.display();
    }));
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
