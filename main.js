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
var rid = () => Math.random().toString(36).slice(2, 10);
var ZenWorkspaces = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.switching = false;
    this.stripEl = null;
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
      if (this.data.workspaces.length === 0) {
        const ws = this.makeWorkspace("Main");
        this.data.workspaces.push(ws);
        this.data.activeId = ws.id;
        this.captureCurrent();
        await this.persist();
      }
      if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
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
    var _a;
    if (!this.switching && this.current()) {
      this.captureCurrent();
      this.saveData(this.data);
    }
    (_a = this.stripEl) == null ? void 0 : _a.remove();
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
    const res = await promptWorkspace(this.app, "New workspace", "", "");
    if (!res) return;
    const ws = this.makeWorkspace(res.name, res.icon);
    this.data.workspaces.push(ws);
    await this.persist();
    this.render();
    if (switchToIt) await this.switchTo(ws.id);
  }
  async editWorkspace(ws) {
    const res = await promptWorkspace(this.app, "Edit workspace", ws.name, ws.icon);
    if (!res) return;
    ws.name = res.name;
    ws.icon = res.icon;
    await this.persist();
    this.render();
  }
  async deleteWorkspace(ws) {
    if (this.data.workspaces.length < 2) {
      new import_obsidian.Notice("Can't delete the only workspace.");
      return;
    }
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
        menu.addItem((i) => i.setTitle("Edit name / icon").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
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
      name: "Rename current workspace",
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
function promptWorkspace(app, title, name, icon) {
  return new Promise((resolve) => {
    const modal = new import_obsidian.Modal(app);
    let done = false;
    const submit = () => {
      if (!name.trim()) {
        new import_obsidian.Notice("Name can't be empty.");
        return;
      }
      done = true;
      resolve({ name: name.trim(), icon: icon.trim() });
      modal.close();
    };
    modal.titleEl.setText(title);
    new import_obsidian.Setting(modal.contentEl).setName("Name").addText((t) => {
      t.setValue(name).onChange((v) => name = v);
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit();
      });
      setTimeout(() => t.inputEl.focus(), 0);
    });
    new import_obsidian.Setting(modal.contentEl).setName("Icon").setDesc("Optional. A Lucide icon name (e.g. briefcase, book, flask-conical) or an emoji.").addText((t) => {
      t.setValue(icon).onChange((v) => icon = v);
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submit();
      });
    });
    new import_obsidian.Setting(modal.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(submit));
    modal.onClose = () => {
      if (!done) resolve(null);
    };
    modal.open();
  });
}
