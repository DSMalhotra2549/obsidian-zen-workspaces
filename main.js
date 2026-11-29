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
var DEFAULT_DATA = { workspaces: [], activeId: null };
var BACKUP_EVERY_MS = 30 * 60 * 1e3;
var BACKUPS_KEPT = 30;
var rid = () => Math.random().toString(36).slice(2, 10);
var ZenWorkspaces = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.switching = false;
    this.stripEl = null;
    this.accentStyleEl = null;
    this.lastBackup = 0;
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
  async onload() {
    this.data = Object.assign({}, DEFAULT_DATA, await this.loadData());
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("zen-ws-status", "mod-clickable");
    this.statusEl.onclick = () => new WorkspaceSuggest(this.app, this).open();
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
          var _a;
          if (!((_a = this.stripEl) == null ? void 0 : _a.isConnected)) this.render();
          this.autoSave();
        })
      );
      this.registerEvent(this.app.workspace.on("quit", () => this.captureCurrent()));
    });
    this.registerCommands();
  }
  onunload() {
    var _a, _b;
    if (!this.switching && this.current()) {
      this.captureCurrent();
      this.saveData(this.data);
    }
    (_a = this.stripEl) == null ? void 0 : _a.remove();
    (_b = this.accentStyleEl) == null ? void 0 : _b.remove();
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
    this.switching = true;
    this.autoSave.cancel();
    try {
      this.captureCurrent();
      this.data.activeId = id;
      this.render();
      this.applyAppearance(target);
      await this.applyLayout(target);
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
    const res = await promptWorkspace(this, "New workspace", { name: "", icon: "", appearance: {} });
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
    const res = await promptWorkspace(this, "Edit workspace", { name: ws.name, icon: ws.icon, appearance: (_a = ws.appearance) != null ? _a : {} });
    if (!res) return;
    ws.name = res.name;
    ws.icon = res.icon;
    ws.appearance = res.appearance;
    await this.persist();
    if (ws.id === this.data.activeId) this.applyAppearance(ws);
    this.render();
  }
  async deleteWorkspace(ws) {
    if (this.data.workspaces.length < 2) {
      new import_obsidian.Notice("Can't delete the only workspace.");
      return;
    }
    await this.backup("before-delete");
    if (ws.id === this.data.activeId) {
      const other = this.data.workspaces.find((w) => w.id !== ws.id);
      await this.switchTo(other.id);
    }
    this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
    await this.persist();
    this.render();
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
  /** Move the active tab into another workspace's saved layout. */
  async moveActiveTabTo(target) {
    const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
    if (!leaf || target.id === this.data.activeId) return;
    const state = leaf.getViewState();
    if (!target.main) {
      target.main = {
        id: rid(),
        type: "split",
        direction: "vertical",
        children: [{ id: rid(), type: "tabs", children: [] }]
      };
    }
    const tabs = findFirstTabs(target.main);
    if (!tabs) {
      new import_obsidian.Notice("Couldn't find a tab group in that workspace.");
      return;
    }
    const leafId = rid();
    tabs.children.push({ id: leafId, type: "leaf", state });
    tabs.currentTab = tabs.children.length - 1;
    target.active = leafId;
    leaf.detach();
    this.captureCurrent();
    await this.persist();
    new import_obsidian.Notice(`Moved tab to "${target.name}"`);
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
  /** Apply a workspace's theme / light-dark mode / accent, falling back to the defaults. */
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
    this.applyAccent((_h = ws.appearance) == null ? void 0 : _h.accent);
  }
  applyAccent(hex) {
    var _a;
    const hsl = hex ? hexToHsl(hex) : null;
    if (!hsl) {
      (_a = this.accentStyleEl) == null ? void 0 : _a.remove();
      this.accentStyleEl = null;
      return;
    }
    if (!this.accentStyleEl) this.accentStyleEl = document.head.createEl("style", { attr: { id: "zen-ws-accent" } });
    const [h, s, l] = hsl;
    this.accentStyleEl.textContent = `body { --accent-h: ${h} !important; --accent-s: ${s}% !important; --accent-l: ${l}% !important; }`;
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
      const files = (await this.listBackups()).slice(BACKUPS_KEPT);
      for (const f of files) await ad.remove(f);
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
      this.data = Object.assign({}, DEFAULT_DATA, parsed);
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
  // ---------- UI ----------
  render() {
    const ws = this.current();
    this.statusEl.setText(ws ? `\u25C6 ${ws.name}` : "");
    this.renderStrip();
  }
  renderStrip() {
    var _a, _b;
    const host = (_a = this.app.workspace.leftSplit) == null ? void 0 : _a.containerEl;
    if (!host) return;
    if (!this.stripEl || this.stripEl.parentElement !== host) {
      (_b = this.stripEl) == null ? void 0 : _b.remove();
      this.stripEl = host.createDiv({ cls: "zen-ws-strip" });
      this.stripEl.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
          this.cycle((e.deltaY || e.deltaX) > 0 ? 1 : -1);
        },
        { passive: false }
      );
    }
    const strip = this.stripEl;
    strip.empty();
    for (const ws of this.data.workspaces) {
      const btn = strip.createDiv({ cls: "zen-ws-btn" });
      if (ws.id === this.data.activeId) btn.addClass("is-active");
      btn.setAttr("aria-label", ws.name);
      renderIcon(btn, ws);
      btn.onclick = () => this.switchTo(ws.id);
      btn.oncontextmenu = (e) => {
        const menu = new import_obsidian.Menu();
        menu.addItem((i) => i.setTitle("Edit name / icon / theme").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
        menu.addItem((i) => i.setTitle("Move left").setIcon("arrow-left").onClick(() => this.moveWorkspace(ws, -1)));
        menu.addItem((i) => i.setTitle("Move right").setIcon("arrow-right").onClick(() => this.moveWorkspace(ws, 1)));
        menu.addSeparator();
        menu.addItem((i) => i.setTitle("Delete workspace").setIcon("trash").onClick(() => this.deleteWorkspace(ws)));
        menu.showAtMouseEvent(e);
      };
    }
    const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add" });
    add.setAttr("aria-label", "New workspace");
    (0, import_obsidian.setIcon)(add, "plus");
    add.onclick = () => this.createWorkspace();
  }
  registerCommands() {
    this.addCommand({ id: "switch", name: "Switch workspace\u2026", callback: () => new WorkspaceSuggest(this.app, this).open() });
    this.addCommand({ id: "next", name: "Next workspace", callback: () => this.cycle(1) });
    this.addCommand({ id: "previous", name: "Previous workspace", callback: () => this.cycle(-1) });
    this.addCommand({ id: "new", name: "New workspace", callback: () => this.createWorkspace() });
    this.addCommand({
      id: "edit",
      name: "Edit current workspace (name / icon / theme)",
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
      callback: async () => {
        this.data.defaultAppearance = this.readAppearance();
        await this.persist();
        new import_obsidian.Notice(`Default theme set to "${this.data.defaultAppearance.theme || "Default"}".`);
      }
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
function renderIcon(el, ws) {
  if (ws.icon) {
    (0, import_obsidian.setIcon)(el, ws.icon);
    if (el.querySelector("svg")) return;
    el.setText(ws.icon);
    return;
  }
  const initials = ws.name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
  el.setText(initials || "?");
}
var WorkspaceSuggest = class extends import_obsidian.SuggestModal {
  constructor(app, plugin, onPick) {
    super(app);
    this.plugin = plugin;
    this.onPick = onPick;
    this.setPlaceholder(onPick ? "Move tab to workspace\u2026" : "Switch to workspace\u2026");
  }
  getSuggestions(q) {
    const s = q.toLowerCase();
    return this.plugin.data.workspaces.filter((w) => w.name.toLowerCase().includes(s));
  }
  renderSuggestion(ws, el) {
    const isActive = ws.id === this.plugin.data.activeId;
    el.setText(ws.name + (isActive ? "  (current)" : ""));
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
    const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)_(.+)\.json$/.exec(f);
    el.setText(m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} \xB7 ${m[5]}` : f.split("/").pop());
  }
  onChooseSuggestion(f) {
    this.onPick(f);
  }
};
var KEEP = "__default__";
function promptWorkspace(plugin, title, init) {
  return new Promise((resolve) => {
    const app = plugin.app;
    let { name, icon } = init;
    const ap = { ...init.appearance };
    const modal = new import_obsidian.Modal(app);
    let done = false;
    const submit = () => {
      if (!name.trim()) {
        new import_obsidian.Notice("Name can't be empty.");
        return;
      }
      done = true;
      const clean = {};
      if (ap.theme !== void 0) clean.theme = ap.theme;
      if (ap.mode) clean.mode = ap.mode;
      if (ap.accent) clean.accent = ap.accent;
      resolve({ name: name.trim(), icon: icon.trim(), appearance: clean });
      modal.close();
    };
    const onEnter = (el) => el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    modal.titleEl.setText(title);
    new import_obsidian.Setting(modal.contentEl).setName("Name").addText((t) => {
      t.setValue(name).onChange((v) => name = v);
      onEnter(t.inputEl);
      setTimeout(() => t.inputEl.focus(), 0);
    });
    new import_obsidian.Setting(modal.contentEl).setName("Icon").setDesc("Optional. A Lucide icon name (e.g. briefcase, book, flask-conical) or an emoji.").addText((t) => {
      t.setValue(icon).onChange((v) => icon = v);
      onEnter(t.inputEl);
    });
    const def = plugin.data.defaultAppearance;
    new import_obsidian.Setting(modal.contentEl).setName("Theme").setDesc("Switches when you enter this workspace.").addDropdown((d) => {
      d.addOption(KEEP, `Use default (${(def == null ? void 0 : def.theme) || "Default"})`);
      d.addOption("", "Obsidian default");
      for (const t of plugin.installedThemes()) d.addOption(t, t);
      d.setValue(ap.theme === void 0 ? KEEP : ap.theme);
      d.onChange((v) => ap.theme = v === KEEP ? void 0 : v);
    });
    new import_obsidian.Setting(modal.contentEl).setName("Light / dark").addDropdown((d) => {
      var _a;
      d.addOption("", `Use default (${(def == null ? void 0 : def.mode) === "moonstone" ? "light" : "dark"})`);
      d.addOption("obsidian", "Dark");
      d.addOption("moonstone", "Light");
      d.setValue((_a = ap.mode) != null ? _a : "");
      d.onChange((v) => ap.mode = v || void 0);
    });
    const accent = new import_obsidian.Setting(modal.contentEl).setName("Accent color");
    const setDesc = () => accent.setDesc(ap.accent ? ap.accent : "Using the theme's accent.");
    setDesc();
    accent.addColorPicker((c) => {
      c.setValue(ap.accent || "#7c3aed");
      c.onChange((v) => {
        ap.accent = v;
        setDesc();
      });
    }).addExtraButton(
      (b) => b.setIcon("rotate-ccw").setTooltip("Use theme accent").onClick(() => {
        ap.accent = void 0;
        setDesc();
      })
    );
    new import_obsidian.Setting(modal.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(submit));
    modal.onClose = () => {
      if (!done) resolve(null);
    };
    modal.open();
  });
}
