import {
	App, Menu, Modal, Notice, Plugin, PluginSettingTab, Setting, SuggestModal, TFile, WorkspaceLeaf,
	debounce, getIconIds, setIcon,
} from "obsidian";

// ---------- types ----------

interface Appearance {
	/** Community theme name. undefined = use default; "" = Obsidian's built-in theme. */
	theme?: string;
	/** "obsidian" (dark) | "moonstone" (light). undefined = use default. */
	mode?: string;
	/** Workspace color (hex). Tints the icon / tab bar and optionally Obsidian's accent. */
	accent?: string;
}

interface Workspace {
	id: string;
	name: string;
	/** Icon id (e.g. "lucide-book" or "book") or any short text/emoji. Empty = initials. */
	icon: string;
	/** Serialized main-area layout (from workspace.getLayout().main). null = never opened yet. */
	main: any | null;
	active: string | null;
	appearance?: Appearance;
}

interface Settings {
	stripLocation: "ribbon" | "sidebar";
	hoverCard: boolean;
	flashName: boolean;
	animate: boolean;
	tintTabs: boolean;
	colorAsAccent: boolean;
}

interface PluginData {
	workspaces: Workspace[];
	activeId: string | null;
	/** Theme + mode used by workspaces that don't override them. */
	defaultAppearance?: { theme: string; mode: string };
	settings: Settings;
}

const DEFAULT_SETTINGS: Settings = {
	stripLocation: "ribbon",
	hoverCard: true,
	flashName: true,
	animate: true,
	tintTabs: true,
	colorAsAccent: true,
};

const defaultData = (): PluginData => ({ workspaces: [], activeId: null, settings: { ...DEFAULT_SETTINGS } });

const BACKUP_EVERY_MS = 30 * 60 * 1000;
const BACKUPS_KEPT = 30;

const PRESET_COLORS = ["#e11d48", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#0ea5e9", "#6366f1", "#a855f7", "#ec4899", "#64748b"];

const POPULAR_ICONS = [
	"home", "briefcase", "book", "book-open", "graduation-cap", "flask-conical", "brain", "lightbulb",
	"code", "terminal", "cpu", "database", "pen-tool", "palette", "music", "camera", "film", "gamepad-2",
	"heart", "star", "sparkles", "zap", "flame", "leaf", "sun", "moon", "coffee", "globe", "map", "plane",
	"dumbbell", "target", "rocket", "calendar", "clock", "inbox", "archive", "folder", "file-text",
	"list-todo", "check-square", "users", "user", "message-circle", "mail", "bookmark", "tag", "layers",
	"box", "wallet", "shopping-cart", "landmark", "scale", "microscope", "calculator", "sigma",
];

const rid = () => Math.random().toString(36).slice(2, 10);

// ---------- plugin ----------

export default class ZenWorkspaces extends Plugin {
	data!: PluginData;
	private switching = false;
	private stripEl: HTMLElement | null = null;
	private statusEl!: HTMLElement;
	private colorStyleEl: HTMLStyleElement | null = null;
	private flashEl: HTMLElement | null = null;
	private hover = new HoverCard(this);
	private lastBackup = 0;
	private dragWsId: string | null = null;
	private draggedLeaf: WorkspaceLeaf | null = null;

	private autoSave = debounce(
		() => {
			if (this.switching) return;
			this.captureCurrent();
			this.persist();
		},
		400,
		true
	);

	get cfg() {
		return this.data.settings;
	}

	async onload() {
		const loaded = (await this.loadData()) ?? {};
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
			this.applyAppearance(this.current()!);
			this.render();

			this.registerEvent(
				this.app.workspace.on("layout-change", () => {
					if (!this.stripEl?.isConnected) this.render();
					this.autoSave();
				})
			);
			this.registerEvent(this.app.workspace.on("quit", () => this.captureCurrent()));
			// The ribbon can get rebuilt by Obsidian without a layout change; re-attach if so.
			this.registerInterval(window.setInterval(() => { if (!this.stripEl?.isConnected) this.render(); }, 2000));
		});

		// Track which tab is being dragged so it can be dropped onto a workspace icon.
		this.registerDomEvent(document, "dragstart", (e) => {
			this.draggedLeaf = null;
			const header = (e.target as HTMLElement | null)?.closest?.(".workspace-tab-header");
			if (!header) return;
			this.app.workspace.iterateRootLeaves((l) => {
				if ((l as any).tabHeaderEl === header) this.draggedLeaf = l;
			});
		}, { capture: true });
		this.registerDomEvent(document, "dragend", () => { this.draggedLeaf = null; }, { capture: true });

		this.registerCommands();
	}

	onunload() {
		if (!this.switching && this.current()) {
			this.captureCurrent();
			this.saveData(this.data);
		}
		this.stripEl?.remove();
		this.colorStyleEl?.remove();
		this.flashEl?.remove();
		this.hover.hide();
		document.body.removeClass("zen-ws-tint", "zen-ws-has-color");
	}

	// ---------- core ----------

	current(): Workspace | undefined {
		return this.data.workspaces.find((w) => w.id === this.data.activeId);
	}

	makeWorkspace(name: string, icon = ""): Workspace {
		return { id: rid(), name, icon, main: null, active: null };
	}

	captureCurrent() {
		const ws = this.current();
		if (!ws) return;
		const layout = this.app.workspace.getLayout();
		ws.main = layout.main;
		ws.active = (layout.active as string) ?? null;
	}

	async persist() {
		await this.saveData(this.data);
		if (Date.now() - this.lastBackup > BACKUP_EVERY_MS) await this.backup("auto");
	}

	/** Load a workspace's saved tabs into the main area (blank single tab if it has none yet). */
	private async applyLayout(target: Workspace) {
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

	async switchTo(id: string) {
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
			new Notice("Zen Workspaces: couldn't switch workspace (see console).");
		} finally {
			this.switching = false;
			this.render();
		}
	}

	cycle(dir: 1 | -1) {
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

	async editWorkspace(ws: Workspace) {
		const res = await editWorkspaceDialog(this, "Edit workspace", { name: ws.name, icon: ws.icon, appearance: ws.appearance ?? {} });
		if (!res) return;
		ws.name = res.name;
		ws.icon = res.icon;
		ws.appearance = res.appearance;
		await this.persist();
		if (ws.id === this.data.activeId) this.applyAppearance(ws);
		this.render();
	}

	async deleteWorkspace(ws: Workspace, ask = true): Promise<boolean> {
		if (this.data.workspaces.length < 2) {
			new Notice("Can't delete the only workspace.");
			return false;
		}
		if (ask) {
			const n = this.tabInfo(ws).count;
			const ok = await confirmDialog(this.app, `Delete "${ws.name}"?`,
				`Its ${n} tab${n === 1 ? "" : "s"} will be closed. A backup is taken first, so you can restore it.`, "Delete");
			if (!ok) return false;
		}
		await this.backup("before-delete");
		if (ws.id === this.data.activeId) {
			const other = this.data.workspaces.find((w) => w.id !== ws.id)!;
			await this.switchTo(other.id);
		}
		this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
		await this.persist();
		this.render();
		return true;
	}

	async moveWorkspace(ws: Workspace, dir: 1 | -1) {
		const list = this.data.workspaces;
		const i = list.indexOf(ws);
		const j = i + dir;
		if (j < 0 || j >= list.length) return;
		[list[i], list[j]] = [list[j], list[i]];
		await this.persist();
		this.render();
	}

	/** Reorder: put workspace `id` before or after `target`. */
	async reorder(id: string, target: Workspace, after: boolean) {
		const list = this.data.workspaces;
		const moving = list.find((w) => w.id === id);
		if (!moving || moving === target) return;
		list.splice(list.indexOf(moving), 1);
		list.splice(list.indexOf(target) + (after ? 1 : 0), 0, moving);
		await this.persist();
		this.render();
	}

	/** Add a tab (view state) to another workspace's saved layout. */
	private addStateTo(target: Workspace, state: any) {
		if (!target.main) {
			target.main = { id: rid(), type: "split", direction: "vertical", children: [{ id: rid(), type: "tabs", children: [] }] };
		}
		const tabs = findFirstTabs(target.main);
		if (!tabs) throw new Error("no tab group in target workspace");
		// Drop placeholder "New tab"s so the moved tab doesn't sit next to an empty one.
		tabs.children = tabs.children.filter((c: any) => c.state?.type !== "empty");
		const leafId = rid();
		tabs.children.push({ id: leafId, type: "leaf", state });
		tabs.currentTab = tabs.children.length - 1;
		target.active = leafId;
	}

	async moveLeafTo(leaf: WorkspaceLeaf, target: Workspace) {
		if (target.id === this.data.activeId) return;
		try {
			this.addStateTo(target, leaf.getViewState());
		} catch {
			new Notice("Couldn't find a tab group in that workspace.");
			return;
		}
		leaf.detach();
		this.captureCurrent();
		await this.persist();
		this.render();
		new Notice(`Moved tab to "${target.name}"`);
	}

	async moveActiveTabTo(target: Workspace) {
		const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
		if (leaf) await this.moveLeafTo(leaf, target);
	}

	async openFileIn(file: TFile, target: Workspace) {
		if (target.id === this.data.activeId) {
			await this.app.workspace.getLeaf("tab").openFile(file);
			return;
		}
		const type = (this.app as any).viewRegistry?.getTypeByExtension?.(file.extension) ?? "markdown";
		this.addStateTo(target, { type, state: { file: file.path }, title: file.basename });
		await this.persist();
		this.render();
		new Notice(`Opened "${file.basename}" in "${target.name}"`);
	}

	/** Tab count + titles for a workspace (live for the current one). */
	tabInfo(ws: Workspace): { count: number; titles: string[] } {
		const main = ws.id === this.data.activeId ? this.app.workspace.getLayout().main : ws.main;
		const leaves: any[] = [];
		const walk = (n: any) => {
			if (!n) return;
			if (n.type === "leaf") leaves.push(n);
			for (const c of n.children ?? []) walk(c);
		};
		walk(main);
		return { count: leaves.length, titles: leaves.map(leafTitle) };
	}

	// ---------- appearance ----------

	readAppearance(): { theme: string; mode: string } {
		const a = this.app as any;
		return { theme: a.customCss?.theme ?? "", mode: a.vault.getConfig("theme") ?? "obsidian" };
	}

	installedThemes(): string[] {
		const themes = (this.app as any).customCss?.themes ?? {};
		return Object.keys(themes).sort((x, y) => x.localeCompare(y));
	}

	/** Apply a workspace's theme / light-dark mode / color, falling back to the defaults. */
	applyAppearance(ws: Workspace) {
		const a = this.app as any;
		const def = this.data.defaultAppearance ?? this.readAppearance();
		const theme = ws.appearance?.theme ?? def.theme;
		const mode = ws.appearance?.mode ?? def.mode;
		const cur = this.readAppearance();
		try {
			if (theme !== cur.theme && a.customCss?.setTheme) a.customCss.setTheme(theme);
			if (mode !== cur.mode) {
				if (typeof a.changeTheme === "function") a.changeTheme(mode);
				else if (typeof a.setTheme === "function") a.setTheme(mode);
				else { a.vault.setConfig("theme", mode); a.updateTheme?.(); }
			}
		} catch (e) {
			console.error("Zen Workspaces: couldn't apply theme", e);
		}
		this.applyColor(ws.appearance?.accent);
	}

	private applyColor(hex?: string) {
		const hsl = hex ? hexToHsl(hex) : null;
		document.body.toggleClass("zen-ws-tint", this.cfg.tintTabs);
		document.body.toggleClass("zen-ws-has-color", !!hsl);
		if (!hsl) {
			this.colorStyleEl?.remove();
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
		const ws = this.current();
		if (ws) this.applyColor(ws.appearance?.accent);
		this.stripEl?.remove();
		this.stripEl = null;
		this.render();
	}

	// ---------- switch effects ----------

	private animateMain(dir: number) {
		const el = (this.app.workspace.rootSplit as any)?.containerEl as HTMLElement | undefined;
		if (!el) return;
		el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev");
		void el.offsetWidth; // restart the animation
		el.addClass(dir > 0 ? "zen-ws-enter-next" : "zen-ws-enter-prev");
		window.setTimeout(() => el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev"), 300);
	}

	private flash(ws: Workspace) {
		this.flashEl?.remove();
		const root = (this.app.workspace.rootSplit as any)?.containerEl as HTMLElement | undefined;
		const r = root?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
		const el = document.body.createDiv({ cls: "zen-ws-flash" });
		el.style.left = `${r.left + r.width / 2}px`;
		el.style.top = `${r.top + r.height * 0.42}px`;
		if (ws.appearance?.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
		renderIcon(el.createDiv({ cls: "zen-ws-flash-icon" }), ws);
		el.createDiv({ cls: "zen-ws-flash-name", text: ws.name });
		this.flashEl = el;
		window.setTimeout(() => { el.remove(); if (this.flashEl === el) this.flashEl = null; }, 1000);
	}

	// ---------- backups ----------

	private backupDir() {
		return `${this.manifest.dir}/backups`;
	}

	/** Write a timestamped snapshot of all workspaces; keeps the newest BACKUPS_KEPT. Never throws. */
	async backup(reason: string) {
		try {
			const ad = this.app.vault.adapter;
			const dir = this.backupDir();
			if (!(await ad.exists(dir))) await ad.mkdir(dir);
			await ad.write(`${dir}/${timestamp()}_${reason}.json`, JSON.stringify(this.data, null, 1));
			this.lastBackup = Date.now();
			const old = (await this.listBackups()).slice(BACKUPS_KEPT);
			for (const f of old) await ad.remove(f);
		} catch (e) {
			console.error("Zen Workspaces: backup failed", e);
		}
	}

	/** Backup file paths, newest first. */
	async listBackups(): Promise<string[]> {
		const ad = this.app.vault.adapter;
		const dir = this.backupDir();
		if (!(await ad.exists(dir))) return [];
		const { files } = await ad.list(dir);
		return files.filter((f) => f.endsWith(".json")).sort().reverse();
	}

	async restoreBackup(path: string) {
		let parsed: PluginData;
		try {
			parsed = JSON.parse(await this.app.vault.adapter.read(path));
			if (!Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) throw new Error("no workspaces in file");
		} catch (e) {
			console.error("Zen Workspaces: bad backup", e);
			new Notice("That backup couldn't be read.");
			return;
		}
		this.captureCurrent();
		await this.backup("before-restore");
		this.switching = true;
		this.autoSave.cancel();
		try {
			// Restore workspaces only; keep the current plugin settings.
			this.data = Object.assign(defaultData(), parsed, { settings: this.data.settings });
			if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
			const ws = this.current()!;
			this.applyAppearance(ws);
			await this.applyLayout(ws);
			await this.saveData(this.data);
			new Notice(`Restored ${this.data.workspaces.length} workspace(s) from backup.`);
		} catch (e) {
			console.error("Zen Workspaces: restore failed", e);
			new Notice("Restore failed (see console). Your previous state was backed up first.");
		} finally {
			this.switching = false;
			this.render();
		}
	}

	// ---------- strip UI ----------

	render() {
		const ws = this.current();
		this.statusEl.setText(ws ? `◆ ${ws.name}` : "");
		this.renderStrip();
	}

	private stripHost(): { host: HTMLElement; vertical: boolean } | null {
		const ribbonOn = (this.app.vault as any).getConfig?.("showRibbon") !== false;
		if (this.cfg.stripLocation === "ribbon" && ribbonOn) {
			const rib = (this.app.workspace.leftRibbon as any)?.containerEl as HTMLElement | undefined;
			if (rib) return { host: rib, vertical: true };
		}
		const side = (this.app.workspace.leftSplit as any)?.containerEl as HTMLElement | undefined;
		return side ? { host: side, vertical: false } : null;
	}

	private renderStrip() {
		const where = this.stripHost();
		if (!where) return;
		const { host, vertical } = where;
		if (!this.stripEl || this.stripEl.parentElement !== host) {
			this.stripEl?.remove();
			const strip = createDiv({ cls: ["zen-ws-strip", vertical ? "mod-vertical" : "mod-horizontal"] });
			const actions = vertical ? host.querySelector(":scope > .side-dock-actions") : null;
			if (actions) actions.insertAdjacentElement("afterend", strip);
			else host.appendChild(strip);
			strip.addEventListener(
				"wheel",
				(e: WheelEvent) => {
					e.preventDefault();
					if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
					this.cycle((e.deltaY || e.deltaX) > 0 ? 1 : -1);
				},
				{ passive: false }
			);
			this.stripEl = strip;
		}
		const strip = this.stripEl;
		strip.empty();

		for (const ws of this.data.workspaces) this.renderButton(strip, ws, vertical);

		const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add" });
		add.setAttr("aria-label", "New workspace");
		setIcon(add, "plus");
		add.onclick = () => this.createWorkspace();
	}

	private renderButton(strip: HTMLElement, ws: Workspace, vertical: boolean) {
		const btn = strip.createDiv({ cls: "zen-ws-btn" });
		if (ws.id === this.data.activeId) btn.addClass("is-active");
		if (ws.appearance?.accent) {
			btn.addClass("has-color");
			btn.style.setProperty("--ws-color", ws.appearance.accent);
		}
		if (!this.cfg.hoverCard) btn.setAttr("aria-label", ws.name);
		renderIcon(btn.createDiv({ cls: "zen-ws-btn-icon" }), ws);

		btn.onclick = () => this.switchTo(ws.id);
		btn.oncontextmenu = (e) => {
			this.hover.hide();
			const menu = new Menu();
			menu.addItem((i) => i.setTitle("Edit workspace…").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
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

		// Drag to reorder.
		btn.draggable = true;
		btn.addEventListener("dragstart", (e) => {
			this.dragWsId = ws.id;
			this.hover.hide();
			e.dataTransfer?.setData("text/plain", ws.name);
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
			btn.addClass("is-dragging");
		});
		btn.addEventListener("dragend", () => {
			this.dragWsId = null;
			strip.querySelectorAll(".zen-ws-btn").forEach((b) => b.removeClass("is-dragging", "drop-before", "drop-after", "drop-into"));
		});

		// Drop target: reorder / move a tab here / open a file here.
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
			const kind = this.dragKind();
			if (!kind) return;
			e.preventDefault();
			e.stopPropagation();
			clear();
			if (kind === "reorder" && this.dragWsId) this.reorder(this.dragWsId, ws, this.dropAfter(e, btn, vertical));
			else if (kind === "tab" && this.draggedLeaf) this.moveLeafTo(this.draggedLeaf, ws);
			else if (kind === "file") {
				const file = (this.app as any).dragManager?.draggable?.file;
				if (file instanceof TFile) this.openFileIn(file, ws);
			}
			this.dragWsId = null;
			this.draggedLeaf = null;
		});
	}

	private dragKind(): "reorder" | "tab" | "file" | null {
		if (this.dragWsId) return "reorder";
		if (this.draggedLeaf) return "tab";
		const d = (this.app as any).dragManager?.draggable;
		if (d?.type === "file" && d.file instanceof TFile) return "file";
		return null;
	}

	private dropAfter(e: DragEvent, el: HTMLElement, vertical: boolean) {
		const r = el.getBoundingClientRect();
		return vertical ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
	}

	// ---------- commands ----------

	private registerCommands() {
		this.addCommand({ id: "switch", name: "Switch workspace…", callback: () => new WorkspaceSuggest(this.app, this).open() });
		this.addCommand({ id: "next", name: "Next workspace", callback: () => this.cycle(1) });
		this.addCommand({ id: "previous", name: "Previous workspace", callback: () => this.cycle(-1) });
		this.addCommand({ id: "new", name: "New workspace", callback: () => this.createWorkspace() });
		this.addCommand({
			id: "edit",
			name: "Edit current workspace (name / icon / color / theme)",
			callback: () => { const ws = this.current(); if (ws) this.editWorkspace(ws); },
		});
		this.addCommand({
			id: "delete",
			name: "Delete current workspace",
			callback: () => { const ws = this.current(); if (ws) this.deleteWorkspace(ws); },
		});
		this.addCommand({
			id: "move-tab",
			name: "Move current tab to workspace…",
			callback: () => new WorkspaceSuggest(this.app, this, (ws) => this.moveActiveTabTo(ws)).open(),
		});
		this.addCommand({
			id: "backup-now",
			name: "Back up workspaces now",
			callback: async () => { this.captureCurrent(); await this.backup("manual"); new Notice("Workspaces backed up."); },
		});
		this.addCommand({
			id: "restore",
			name: "Restore workspaces from backup…",
			callback: async () => {
				const files = await this.listBackups();
				if (files.length === 0) { new Notice("No backups yet."); return; }
				new BackupSuggest(this.app, files, (f) => this.restoreBackup(f)).open();
			},
		});
		this.addCommand({
			id: "set-default-theme",
			name: "Use current Obsidian theme as the default for workspaces",
			callback: () => this.setDefaultThemeFromCurrent(),
		});
		for (let n = 1; n <= 9; n++) {
			this.addCommand({
				id: `switch-${n}`,
				name: `Switch to workspace ${n}`,
				callback: () => { const ws = this.data.workspaces[n - 1]; if (ws) this.switchTo(ws.id); },
			});
		}
	}

	async setDefaultThemeFromCurrent() {
		this.data.defaultAppearance = this.readAppearance();
		await this.persist();
		new Notice(`Default theme set to "${this.data.defaultAppearance.theme || "Obsidian default"}".`);
	}
}

// ---------- hover card ----------

class HoverCard {
	private el: HTMLElement | null = null;
	private timer = 0;
	constructor(private plugin: ZenWorkspaces) {}

	show(anchor: HTMLElement, ws: Workspace, vertical: boolean) {
		this.hide();
		this.timer = window.setTimeout(() => this.open(anchor, ws, vertical), 300);
	}

	hide() {
		window.clearTimeout(this.timer);
		this.el?.remove();
		this.el = null;
	}

	private open(anchor: HTMLElement, ws: Workspace, vertical: boolean) {
		if (!anchor.isConnected) return;
		const { count, titles } = this.plugin.tabInfo(ws);
		const el = document.body.createDiv({ cls: "zen-ws-hover" });
		if (ws.appearance?.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
		const head = el.createDiv({ cls: "zen-ws-hover-head" });
		const chip = head.createDiv({ cls: "zen-ws-chip" });
		renderIcon(chip, ws);
		const text = head.createDiv();
		text.createDiv({ cls: "zen-ws-hover-name", text: ws.name });
		const cur = ws.id === this.plugin.data.activeId;
		text.createDiv({ cls: "zen-ws-hover-meta", text: `${count} tab${count === 1 ? "" : "s"}${cur ? " · current" : ""}` });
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
}

// ---------- helpers ----------

/** A main-area layout with a single empty tab. */
function emptyMain(): { main: any; active: string } {
	const leafId = rid();
	return {
		main: {
			id: rid(),
			type: "split",
			direction: "vertical",
			children: [
				{ id: rid(), type: "tabs", children: [{ id: leafId, type: "leaf", state: { type: "empty", state: {} } }] },
			],
		},
		active: leafId,
	};
}

function findFirstTabs(node: any): any | null {
	if (!node) return null;
	if (node.type === "tabs") return node;
	for (const c of node.children ?? []) {
		const f = findFirstTabs(c);
		if (f) return f;
	}
	return null;
}

function leafTitle(leaf: any): string {
	const s = leaf.state ?? {};
	if (s.title) return s.title;
	const file: string | undefined = s.state?.file;
	if (file) return file.split("/").pop()!.replace(/\.md$/, "");
	if (s.type === "empty") return "New tab";
	return s.type ?? "Tab";
}

function timestamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function hexToHsl(hex: string): [number, number, number] | null {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!m) return null;
	const n = parseInt(m[1], 16);
	const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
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

const stripLucide = (id: string) => id.replace(/^lucide-/, "");

function renderIcon(el: HTMLElement, ws: { name: string; icon: string }) {
	el.empty();
	if (ws.icon) {
		setIcon(el, ws.icon);
		if (el.querySelector("svg")) return;
		el.setText(ws.icon);
		return;
	}
	const initials = ws.name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
	el.setText(initials || "?");
}

function confirmDialog(app: App, title: string, body: string, cta: string): Promise<boolean> {
	return new Promise((resolve) => {
		const m = new Modal(app);
		let ok = false;
		m.titleEl.setText(title);
		m.contentEl.createEl("p", { text: body });
		new Setting(m.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => m.close()))
			.addButton((b) => b.setButtonText(cta).setWarning().onClick(() => { ok = true; m.close(); }));
		m.onClose = () => resolve(ok);
		m.open();
	});
}

// ---------- switcher modals ----------

class WorkspaceSuggest extends SuggestModal<Workspace> {
	constructor(app: App, private plugin: ZenWorkspaces, private onPick?: (ws: Workspace) => void) {
		super(app);
		this.modalEl.addClass("zen-ws-switcher");
		this.setPlaceholder(onPick ? "Move tab to workspace…" : "Switch to workspace…");
		this.setInstructions([
			{ command: "1–9", purpose: "jump" },
			{ command: "↵", purpose: onPick ? "move here" : "switch" },
			{ command: "esc", purpose: "close" },
		]);
		// Number keys jump straight to a workspace (when the search box is empty).
		this.inputEl.addEventListener("keydown", (e) => {
			if (!/^[1-9]$/.test(e.key) || this.inputEl.value !== "") return;
			const ws = this.plugin.data.workspaces[Number(e.key) - 1];
			if (!ws) return;
			e.preventDefault();
			this.close();
			this.onChooseSuggestion(ws);
		});
	}
	getSuggestions(q: string) {
		const s = q.toLowerCase();
		return this.plugin.data.workspaces.filter((w) => w.name.toLowerCase().includes(s));
	}
	renderSuggestion(ws: Workspace, el: HTMLElement) {
		el.addClass("zen-ws-suggestion");
		if (ws.appearance?.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
		renderIcon(el.createDiv({ cls: "zen-ws-chip" }), ws);
		const body = el.createDiv({ cls: "zen-ws-suggestion-body" });
		body.createDiv({ cls: "zen-ws-suggestion-name", text: ws.name });
		const { count } = this.plugin.tabInfo(ws);
		const cur = ws.id === this.plugin.data.activeId;
		body.createDiv({ cls: "zen-ws-suggestion-meta", text: `${count} tab${count === 1 ? "" : "s"}${cur ? " · current" : ""}` });
		const idx = this.plugin.data.workspaces.indexOf(ws);
		if (idx < 9) el.createEl("kbd", { cls: "zen-ws-suggestion-key", text: String(idx + 1) });
	}
	onChooseSuggestion(ws: Workspace) {
		if (this.onPick) this.onPick(ws);
		else this.plugin.switchTo(ws.id);
	}
}

class BackupSuggest extends SuggestModal<string> {
	constructor(app: App, private files: string[], private onPick: (f: string) => void) {
		super(app);
		this.setPlaceholder("Pick a backup to restore (your current state is backed up first)…");
	}
	getSuggestions(q: string) {
		return this.files.filter((f) => f.toLowerCase().includes(q.toLowerCase()));
	}
	renderSuggestion(f: string, el: HTMLElement) {
		el.setText(backupLabel(f));
	}
	onChooseSuggestion(f: string) {
		this.onPick(f);
	}
}

/** "…/2026-11-30_14-05-33_auto.json" → "2026-11-30 14:05:33 · auto" */
function backupLabel(f: string): string {
	const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)_(.+)\.json$/.exec(f);
	return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} · ${m[5]}` : f.split("/").pop()!;
}

// ---------- edit dialog ----------

interface WorkspaceForm {
	name: string;
	icon: string;
	appearance: Appearance;
}

const KEEP = "__default__";

function editWorkspaceDialog(plugin: ZenWorkspaces, title: string, init: WorkspaceForm): Promise<WorkspaceForm | null> {
	return new Promise((resolve) => new WorkspaceEditModal(plugin, title, init, resolve).open());
}

class WorkspaceEditModal extends Modal {
	private form: WorkspaceForm;
	private done = false;
	private previewChip!: HTMLElement;
	private previewName!: HTMLElement;
	private gridEl!: HTMLElement;
	private swatchesEl!: HTMLElement;
	private iconText!: HTMLInputElement;
	private query = "";
	private allIcons: string[];

	constructor(private plugin: ZenWorkspaces, private heading: string, init: WorkspaceForm, private resolve: (f: WorkspaceForm | null) => void) {
		super(plugin.app);
		this.form = { name: init.name, icon: init.icon, appearance: { ...init.appearance } };
		this.allIcons = getIconIds().filter((id) => id.startsWith("lucide-"));
	}

	onOpen() {
		this.modalEl.addClass("zen-ws-edit");
		this.titleEl.setText(this.heading);
		const c = this.contentEl;

		// Live preview.
		const prev = c.createDiv({ cls: "zen-ws-preview" });
		this.previewChip = prev.createDiv({ cls: "zen-ws-chip mod-large" });
		this.previewName = prev.createDiv({ cls: "zen-ws-preview-name" });

		new Setting(c).setName("Name").addText((t) => {
			t.setPlaceholder("e.g. Study").setValue(this.form.name).onChange((v) => { this.form.name = v; this.updatePreview(); });
			t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") this.submit(); });
			setTimeout(() => t.inputEl.focus(), 0);
		});

		// Icon picker.
		new Setting(c)
			.setName("Icon")
			.setDesc("Pick one below, or type an emoji. Clear it to show initials.")
			.addText((t) => {
				this.iconText = t.inputEl;
				t.setPlaceholder("emoji or icon").setValue(stripLucide(this.form.icon)).onChange((v) => {
					this.form.icon = v.trim();
					this.updatePreview();
					this.renderGrid();
				});
				t.inputEl.addClass("zen-ws-icon-text");
			})
			.addExtraButton((b) => b.setIcon("x").setTooltip("Use initials").onClick(() => this.setIconValue("")));
		const search = c.createEl("input", { cls: "zen-ws-icon-search", attr: { type: "search", placeholder: `Search ${this.allIcons.length} icons…` } });
		search.addEventListener("input", () => { this.query = search.value.trim().toLowerCase(); this.renderGrid(); });
		this.gridEl = c.createDiv({ cls: "zen-ws-icon-grid" });
		this.renderGrid();

		// Color.
		new Setting(c).setName("Color").setDesc("Tints the icon and tab bar, and (if enabled in settings) Obsidian's accent.");
		this.swatchesEl = c.createDiv({ cls: "zen-ws-swatches" });
		this.renderSwatches();

		// Theme + mode.
		const def = this.plugin.data.defaultAppearance;
		const ap = this.form.appearance;
		new Setting(c)
			.setName("Theme")
			.setDesc("Switches when you enter this workspace.")
			.addDropdown((d) => {
				d.addOption(KEEP, `Use default (${def?.theme || "Obsidian default"})`);
				d.addOption("", "Obsidian default");
				for (const t of this.plugin.installedThemes()) d.addOption(t, t);
				d.setValue(ap.theme === undefined ? KEEP : ap.theme);
				d.onChange((v) => (ap.theme = v === KEEP ? undefined : v));
			});
		new Setting(c).setName("Light / dark").addDropdown((d) => {
			d.addOption("", `Use default (${def?.mode === "moonstone" ? "light" : "dark"})`);
			d.addOption("obsidian", "Dark");
			d.addOption("moonstone", "Light");
			d.setValue(ap.mode ?? "");
			d.onChange((v) => (ap.mode = v || undefined));
		});

		new Setting(c)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()));

		this.updatePreview();
	}

	onClose() {
		this.contentEl.empty();
		if (!this.done) this.resolve(null);
	}

	private submit() {
		if (!this.form.name.trim()) { new Notice("Name can't be empty."); return; }
		const ap = this.form.appearance;
		const clean: Appearance = {};
		if (ap.theme !== undefined) clean.theme = ap.theme;
		if (ap.mode) clean.mode = ap.mode;
		if (ap.accent) clean.accent = ap.accent;
		this.done = true;
		this.resolve({ name: this.form.name.trim(), icon: this.form.icon.trim(), appearance: clean });
		this.close();
	}

	private setIconValue(icon: string) {
		this.form.icon = icon;
		this.iconText.value = stripLucide(icon);
		this.updatePreview();
		this.renderGrid();
	}

	private updatePreview() {
		const name = this.form.name.trim() || "Workspace";
		renderIcon(this.previewChip, { name, icon: this.form.icon });
		this.previewName.setText(name);
		const color = this.form.appearance.accent;
		for (const el of [this.previewChip, this.previewName]) {
			if (color) el.style.setProperty("--ws-color", color);
			else el.style.removeProperty("--ws-color");
		}
	}

	private renderGrid() {
		const grid = this.gridEl;
		grid.empty();
		const q = this.query;
		const ids = q
			? this.allIcons.filter((id) => id.includes(q))
			: POPULAR_ICONS.map((n) => `lucide-${n}`).filter((id) => this.allIcons.includes(id));
		const selected = stripLucide(this.form.icon);
		for (const id of ids.slice(0, 120)) {
			const cell = grid.createDiv({ cls: "zen-ws-icon-cell", attr: { "aria-label": stripLucide(id) } });
			setIcon(cell, id);
			if (stripLucide(id) === selected) cell.addClass("is-selected");
			cell.onclick = () => this.setIconValue(id);
		}
		if (ids.length === 0) grid.createDiv({ cls: "zen-ws-icon-empty", text: "No icons match." });
		else if (ids.length > 120) grid.createDiv({ cls: "zen-ws-icon-empty", text: `+${ids.length - 120} more, keep typing…` });
	}

	private renderSwatches() {
		const el = this.swatchesEl;
		el.empty();
		const ap = this.form.appearance;
		const pick = (c?: string) => { ap.accent = c; this.renderSwatches(); this.updatePreview(); };

		const none = el.createDiv({ cls: "zen-ws-swatch mod-none", attr: { "aria-label": "No color" } });
		setIcon(none, "ban");
		if (!ap.accent) none.addClass("is-selected");
		none.onclick = () => pick(undefined);

		for (const c of PRESET_COLORS) {
			const s = el.createDiv({ cls: "zen-ws-swatch", attr: { "aria-label": c } });
			s.style.setProperty("--ws-color", c);
			if (ap.accent?.toLowerCase() === c) s.addClass("is-selected");
			s.onclick = () => pick(c);
		}

		const isCustom = !!ap.accent && !PRESET_COLORS.includes(ap.accent.toLowerCase());
		const custom = el.createEl("label", { cls: "zen-ws-swatch mod-custom", attr: { "aria-label": "Custom color" } });
		if (isCustom) { custom.addClass("is-selected"); custom.style.setProperty("--ws-color", ap.accent!); }
		else setIcon(custom, "pipette");
		const input = custom.createEl("input", { attr: { type: "color" } });
		input.value = ap.accent || "#7c3aed";
		input.addEventListener("change", () => pick(input.value));
	}
}

// ---------- settings tab ----------

class ZenSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ZenWorkspaces) {
		super(app, plugin);
	}

	display() {
		const c = this.containerEl;
		const p = this.plugin;
		const s = p.cfg;
		c.empty();
		c.addClass("zen-ws-settings");

		// Workspaces list.
		new Setting(c).setName("Workspaces").setHeading();
		p.data.workspaces.forEach((ws, i) => {
			const { count } = p.tabInfo(ws);
			const cur = ws.id === p.data.activeId;
			const row = new Setting(c).setName(ws.name).setDesc(`${count} tab${count === 1 ? "" : "s"}${cur ? " · current" : ""}`);
			const chip = createDiv({ cls: "zen-ws-chip" });
			if (ws.appearance?.accent) chip.style.setProperty("--ws-color", ws.appearance.accent);
			renderIcon(chip, ws);
			row.settingEl.prepend(chip);
			row
				.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0)
					.onClick(async () => { await p.moveWorkspace(ws, -1); this.display(); }))
				.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === p.data.workspaces.length - 1)
					.onClick(async () => { await p.moveWorkspace(ws, 1); this.display(); }))
				.addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(async () => { await p.editWorkspace(ws); this.display(); }))
				.addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(async () => { await p.deleteWorkspace(ws); this.display(); }));
		});
		new Setting(c).addButton((b) => b.setButtonText("New workspace").setCta().onClick(async () => {
			await p.createWorkspace(false);
			this.display();
		}));

		const toggle = (name: string, desc: string, key: keyof Settings) =>
			new Setting(c).setName(name).setDesc(desc).addToggle((t) =>
				t.setValue(s[key] as boolean).onChange(async (v) => {
					(s as any)[key] = v;
					await p.persist();
					p.refresh();
				})
			);

		new Setting(c).setName("Switcher").setHeading();
		new Setting(c)
			.setName("Location")
			.setDesc("Where the workspace icons live.")
			.addDropdown((d) => d
				.addOption("ribbon", "Left ribbon (vertical)")
				.addOption("sidebar", "Bottom of left sidebar")
				.setValue(s.stripLocation)
				.onChange(async (v) => { s.stripLocation = v as Settings["stripLocation"]; await p.persist(); p.refresh(); }));
		toggle("Hover card", "Show a workspace's tabs when you hover its icon.", "hoverCard");

		new Setting(c).setName("Switching").setHeading();
		toggle("Show name on switch", "Briefly flash the workspace name in the middle of the screen.", "flashName");
		toggle("Switch animation", "A quick slide/fade of the tab area so switching reads as moving.", "animate");

		new Setting(c).setName("Color & theme").setHeading();
		toggle("Tint tab bar", "Color the tab bar with the current workspace's color.", "tintTabs");
		toggle("Use workspace color as accent", "Also recolor Obsidian's accent (links, buttons, checkboxes).", "colorAsAccent");
		const def = p.data.defaultAppearance;
		new Setting(c)
			.setName("Default theme")
			.setDesc(`Workspaces without their own theme use: ${def?.theme || "Obsidian default"} (${def?.mode === "moonstone" ? "light" : "dark"}).`)
			.addButton((b) => b.setButtonText("Use current theme").onClick(async () => { await p.setDefaultThemeFromCurrent(); this.display(); }));

		new Setting(c).setName("Backups").setHeading();
		new Setting(c)
			.setName("Automatic backups")
			.setDesc(`Taken on startup, every 30 min while you work, and before deleting or restoring. The newest ${BACKUPS_KEPT} are kept.`)
			.addButton((b) => b.setButtonText("Back up now").onClick(async () => {
				p.captureCurrent();
				await p.backup("manual");
				new Notice("Workspaces backed up.");
				this.display();
			}));
		const list = c.createDiv({ cls: "zen-ws-backups" });
		p.listBackups().then((files) => {
			if (files.length === 0) { list.createDiv({ cls: "setting-item-description", text: "No backups yet." }); return; }
			for (const f of files.slice(0, 10)) {
				new Setting(list).setName(backupLabel(f)).addButton((b) => b.setButtonText("Restore").onClick(async () => {
					const ok = await confirmDialog(this.app, "Restore this backup?",
						`Workspaces will be replaced with the ones from ${backupLabel(f)}. Your current state is backed up first.`, "Restore");
					if (!ok) return;
					await p.restoreBackup(f);
					this.display();
				}));
			}
			if (files.length > 10) list.createDiv({ cls: "setting-item-description", text: `…and ${files.length - 10} older (use the "Restore workspaces from backup…" command).` });
		});
	}
}
