import {
	App, Menu, Modal, Notice, Plugin, PluginSettingTab, Setting, SuggestModal, TFile, WorkspaceLeaf,
	debounce, getIconIds, prepareFuzzySearch, setIcon,
} from "obsidian";

// ---------- types ----------

interface Appearance {
	/** Community theme name. undefined = use default; "" = Obsidian's built-in theme. */
	theme?: string;
	/** "obsidian" (dark) | "moonstone" (light). undefined = use default. */
	mode?: string;
	/** Workspace color (hex). Tints the icon, background and optionally Obsidian's accent. */
	accent?: string;
}

interface ClosedTab {
	state: any;
	title: string;
	at: number;
}

/** Lightweight per-workspace sidebar state: we don't rebuild sidebar views, just restore what's showing. */
interface SideState {
	collapsed: boolean;
	size?: number;
	/** Active view type in each tab group of the sidebar, in order. */
	active: (string | null)[];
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
	archived?: boolean;
	/** Recently closed tabs, newest first. */
	closed?: ClosedTab[];
	/** Seconds of active use per day, keyed "YYYY-MM-DD". */
	time?: Record<string, number>;
	sidebars?: { left?: SideState; right?: SideState };
}

interface Settings {
	hoverCard: boolean;
	flashName: boolean;
	animate: boolean;
	colorAsAccent: boolean;
	background: boolean;
	backgroundStrength: number;
	duplicateWarning: boolean;
	perWorkspaceSidebars: boolean;
	trackTime: boolean;
}

interface PluginData {
	workspaces: Workspace[];
	activeId: string | null;
	/** Theme + mode used by workspaces that don't override them. */
	defaultAppearance?: { theme: string; mode: string };
	settings: Settings;
	/** File paths shown at the top of the strip in every workspace. */
	essentials: string[];
	/** Workspace ids, most recently used first. */
	mru: string[];
}

const DEFAULT_SETTINGS: Settings = {
	hoverCard: true,
	flashName: true,
	animate: true,
	colorAsAccent: true,
	background: true,
	backgroundStrength: 10,
	duplicateWarning: true,
	perWorkspaceSidebars: true,
	trackTime: true,
};

const defaultData = (): PluginData => ({
	workspaces: [], activeId: null, settings: { ...DEFAULT_SETTINGS }, essentials: [], mru: [],
});

const BACKUP_EVERY_MS = 30 * 60 * 1000;
const BACKUPS_KEPT = 30;
const CLOSED_KEPT = 10;
const TIME_TICK_S = 30;
const IDLE_AFTER_MS = 3 * 60 * 1000;
const TIME_DAYS_KEPT = 90;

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

interface TabEntry {
	id: string;
	title: string;
	file?: string;
	pinned: boolean;
}

// ---------- plugin ----------

export default class ZenWorkspaces extends Plugin {
	data!: PluginData;
	private switching = false;
	private stripEl: HTMLElement | null = null;
	private statusEl!: HTMLElement;
	private colorStyleEl: HTMLStyleElement | null = null;
	private flashEl: HTMLElement | null = null;
	hover = new HoverCard(this);
	private recent = new RecentSwitcher(this);
	private lastBackup = 0;
	private dragWsId: string | null = null;
	private draggedLeaf: WorkspaceLeaf | null = null;
	private draggedFile: TFile | null = null;
	/** Open tabs in the current workspace at the last layout change (to detect closed tabs). */
	private snapshot = new Map<string, { state: any; title: string }>();
	/** Leaf ids moved to another workspace (not "closed"). */
	private movedIds = new Set<string>();
	/** Suppress duplicate warnings right after switching (layout restore fires file-open). */
	private quietUntil = 0;
	private lastWarned: string | null = null;
	private lastActivity = Date.now();
	private lastTimeSave = Date.now();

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
		this.pruneTime();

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
			if (!this.current() || this.current()!.archived) this.data.activeId = this.visible()[0]?.id ?? this.data.workspaces[0].id;
			this.touchMru(this.data.activeId!);
			await this.backup("startup");
			await this.persist();
			this.applyAppearance(this.current()!);
			this.snapshot = this.takeSnapshot();
			this.quietUntil = Date.now() + 1500;
			this.render();

			this.registerEvent(
				this.app.workspace.on("layout-change", () => {
					if (!this.stripEl?.isConnected) this.render();
					this.trackClosed();
					this.autoSave();
				})
			);
			this.registerEvent(this.app.workspace.on("file-open", (file) => {
				this.updateEssentialHighlight();
				this.checkDuplicate(file);
			}));
			this.registerEvent(this.app.workspace.on("quit", () => this.captureCurrent()));
			// The ribbon can get rebuilt by Obsidian without a layout change; re-attach if so.
			this.registerInterval(window.setInterval(() => { if (!this.stripEl?.isConnected) this.render(); }, 2000));
			this.registerInterval(window.setInterval(() => this.tickTime(), TIME_TICK_S * 1000));
		});

		// Keep saved tabs in *other* workspaces pointing at the right files.
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file.path, oldPath)));
		this.registerEvent(this.app.vault.on("delete", (file) => this.onDelete(file.path)));

		// "Add to essentials" in file / tab menus.
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile)) return;
			const has = this.data.essentials.includes(file.path);
			menu.addItem((i) => i.setTitle(has ? "Remove from essentials" : "Add to essentials").setIcon("star")
				.onClick(() => this.toggleEssential(file.path)));
		}));

		// Activity, for time tracking.
		const active = () => { this.lastActivity = Date.now(); };
		for (const ev of ["keydown", "mousedown", "wheel", "mousemove"] as const) this.registerDomEvent(document, ev, active, { passive: true });

		// Track which tab / explorer file is being dragged so it can be dropped onto a workspace icon.
		this.registerDomEvent(document, "dragstart", (e) => {
			this.draggedLeaf = null;
			this.draggedFile = null;
			const target = e.target as HTMLElement | null;
			const header = target?.closest?.(".workspace-tab-header");
			if (header) {
				this.app.workspace.iterateRootLeaves((l) => {
					if ((l as any).tabHeaderEl === header) this.draggedLeaf = l;
				});
			} else {
				const path = target?.closest?.("[data-path]")?.getAttribute("data-path");
				const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
				if (file instanceof TFile) this.draggedFile = file;
			}
			if (this.draggedLeaf || this.draggedFile) this.stripEl?.addClass("is-item-drag");
		}, { capture: true });
		this.registerDomEvent(document, "dragend", () => {
			this.draggedLeaf = null;
			this.draggedFile = null;
			this.stripEl?.removeClass("is-item-drag");
		}, { capture: true });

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
		this.hover.hide(true);
		this.recent.end();
		document.body.removeClass("zen-ws-bg");
	}

	// ---------- core ----------

	current(): Workspace | undefined {
		return this.data.workspaces.find((w) => w.id === this.data.activeId);
	}

	/** Non-archived workspaces, in strip order. */
	visible(): Workspace[] {
		return this.data.workspaces.filter((w) => !w.archived);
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

	private applySidebars(ws: Workspace) {
		if (!this.cfg.perWorkspaceSidebars || !ws.sidebars) return;
		try {
			applySideState(this.app.workspace.leftSplit, ws.sidebars.left);
			applySideState(this.app.workspace.rightSplit, ws.sidebars.right);
		} catch (e) {
			console.error("Zen Workspaces: couldn't restore sidebars", e);
		}
	}

	async switchTo(id: string) {
		if (this.switching || id === this.data.activeId) return;
		const target = this.data.workspaces.find((w) => w.id === id);
		if (!target) return;
		const list = this.visible();
		const dir = list.indexOf(target) > list.findIndex((w) => w.id === this.data.activeId) ? 1 : -1;

		this.switching = true;
		this.autoSave.cancel();
		this.hover.hide(true);
		this.quietUntil = Date.now() + 1000;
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
			new Notice("Zen Workspaces: couldn't switch workspace (see console).");
		} finally {
			this.switching = false;
			this.snapshot = this.takeSnapshot();
			this.render();
		}
	}

	/** Switch to a workspace and focus one of its tabs. */
	async jumpToTab(ws: Workspace, leafId: string) {
		this.hover.hide(true);
		if (ws.id !== this.data.activeId) {
			selectInLayout(ws.main, leafId);
			ws.active = leafId;
			await this.switchTo(ws.id);
		}
		const leaf = this.app.workspace.getLeafById(leafId);
		if (leaf) this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	cycle(dir: 1 | -1) {
		const list = this.visible();
		if (list.length < 2) return;
		const i = list.findIndex((w) => w.id === this.data.activeId);
		this.switchTo(list[(i + dir + list.length) % list.length].id);
	}

	private touchMru(id: string) {
		this.data.mru = [id, ...this.data.mru.filter((x) => x !== id)];
	}

	/** Visible workspaces, most recently used first. */
	recentList(): Workspace[] {
		const vis = this.visible();
		const byId = new Map(vis.map((w) => [w.id, w]));
		const out: Workspace[] = [];
		for (const id of this.data.mru) { const w = byId.get(id); if (w) { out.push(w); byId.delete(id); } }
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

	async duplicateWorkspace(src: Workspace) {
		if (src.id === this.data.activeId) this.captureCurrent();
		const res = await editWorkspaceDialog(this, "Duplicate workspace", {
			name: `${src.name} copy`, icon: src.icon, appearance: { ...(src.appearance ?? {}) },
		});
		if (!res) return;
		const ws = this.makeWorkspace(res.name, res.icon);
		ws.appearance = res.appearance;
		if (src.main) {
			const { node, ids } = cloneWithNewIds(src.main);
			ws.main = node;
			ws.active = src.active ? ids.get(src.active) ?? null : null;
		}
		if (src.sidebars) ws.sidebars = JSON.parse(JSON.stringify(src.sidebars));
		const list = this.data.workspaces;
		list.splice(list.indexOf(src) + 1, 0, ws);
		await this.persist();
		this.render();
		await this.switchTo(ws.id);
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

	/** Move away from `ws` if it's the current one. Returns false if there's nowhere to go. */
	private async leave(ws: Workspace): Promise<boolean> {
		if (ws.id !== this.data.activeId) return true;
		const other = this.recentList().find((w) => w.id !== ws.id);
		if (!other) return false;
		await this.switchTo(other.id);
		return true;
	}

	async deleteWorkspace(ws: Workspace, ask = true): Promise<boolean> {
		if (this.data.workspaces.length < 2 || (!ws.archived && this.visible().length < 2)) {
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
		if (!(await this.leave(ws))) return false;
		this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
		this.data.mru = this.data.mru.filter((id) => id !== ws.id);
		await this.persist();
		this.render();
		return true;
	}

	async archiveWorkspace(ws: Workspace) {
		if (this.visible().length < 2) {
			new Notice("Can't archive the only workspace.");
			return;
		}
		if (!(await this.leave(ws))) return;
		ws.archived = true;
		await this.persist();
		this.render();
		new Notice(`Archived "${ws.name}". Find it in Settings → Zen Workspaces.`);
	}

	async unarchiveWorkspace(ws: Workspace) {
		ws.archived = false;
		await this.persist();
		this.render();
	}

	async moveWorkspace(ws: Workspace, dir: 1 | -1) {
		// Move among visible workspaces (archived ones keep their place).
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
	async reorder(id: string, target: Workspace, after: boolean) {
		const list = this.data.workspaces;
		const moving = list.find((w) => w.id === id);
		if (!moving || moving === target) return;
		list.splice(list.indexOf(moving), 1);
		list.splice(list.indexOf(target) + (after ? 1 : 0), 0, moving);
		await this.persist();
		this.render();
	}

	/** Add a tab (view state) to another workspace's saved layout. Returns the new leaf id. */
	private addStateTo(target: Workspace, state: any): string {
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
		return leafId;
	}

	async moveLeafTo(leaf: WorkspaceLeaf, target: Workspace) {
		if (target.id === this.data.activeId) return;
		try {
			this.addStateTo(target, leaf.getViewState());
		} catch {
			new Notice("Couldn't find a tab group in that workspace.");
			return;
		}
		this.movedIds.add((leaf as any).id);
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

	/** Tabs of a workspace (live for the current one). */
	tabInfo(ws: Workspace): { count: number; tabs: TabEntry[] } {
		const main = ws.id === this.data.activeId ? this.app.workspace.getLayout().main : ws.main;
		const tabs: TabEntry[] = [];
		eachLeaf(main, (l) => tabs.push({
			id: l.id, title: leafTitle(l), file: l.state?.state?.file, pinned: !!(l.pinned || l.state?.pinned),
		}));
		return { count: tabs.length, tabs };
	}

	async closeUnpinned() {
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateRootLeaves((l) => { if (!(l as any).pinned) leaves.push(l); });
		for (const l of leaves) l.detach();
	}

	// ---------- recently closed ----------

	private takeSnapshot() {
		const m = new Map<string, { state: any; title: string }>();
		this.app.workspace.iterateRootLeaves((l) => {
			const state = l.getViewState();
			if (state.type === "empty") return;
			m.set((l as any).id, { state, title: l.getDisplayText() });
		});
		return m;
	}

	private trackClosed() {
		if (this.switching) return;
		const ws = this.current();
		const now = this.takeSnapshot();
		if (ws) {
			for (const [id, v] of this.snapshot) {
				if (now.has(id)) continue;
				if (this.movedIds.has(id)) { this.movedIds.delete(id); continue; }
				const file = v.state?.state?.file;
				ws.closed = [{ state: v.state, title: v.title, at: Date.now() },
					...(ws.closed ?? []).filter((c) => !file || c.state?.state?.file !== file)].slice(0, CLOSED_KEPT);
			}
		}
		this.snapshot = now;
	}

	/** Closed tabs whose files still exist. */
	closedTabs(ws: Workspace): ClosedTab[] {
		return (ws.closed ?? []).filter((c) => {
			const f = c.state?.state?.file;
			return !f || this.app.vault.getAbstractFileByPath(f);
		});
	}

	async reopenClosed(ws: Workspace, entry: ClosedTab) {
		this.hover.hide(true);
		ws.closed = (ws.closed ?? []).filter((c) => c !== entry);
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

	private onRename(newPath: string, oldPath: string) {
		const fix = (p?: string) =>
			!p ? p : p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : p;
		let changed = false;
		const fixLeaf = (l: any) => {
			const f = l?.state?.state?.file;
			const nf = fix(f);
			if (nf === f) return;
			l.state.state.file = nf;
			if (l.state.title) l.state.title = basename(nf!);
			changed = true;
		};
		for (const ws of this.data.workspaces) {
			// The current workspace's live tabs are updated by Obsidian itself.
			if (ws.id !== this.data.activeId) eachLeaf(ws.main, fixLeaf);
			for (const c of ws.closed ?? []) { const f = c.state?.state?.file; const nf = fix(f); if (nf !== f) { c.state.state.file = nf; c.title = basename(nf!); changed = true; } }
		}
		const ess = this.data.essentials.map((p) => fix(p)!);
		if (ess.some((p, i) => p !== this.data.essentials[i])) { this.data.essentials = ess; changed = true; }
		if (changed) { this.persist(); this.render(); }
	}

	private onDelete(path: string) {
		const gone = (p?: string) => !!p && (p === path || p.startsWith(path + "/"));
		let changed = false;
		for (const ws of this.data.workspaces) {
			if (ws.id !== this.data.activeId && removeLeaves(ws, (l) => gone(l.state?.state?.file))) changed = true;
		}
		const ess = this.data.essentials.filter((p) => !gone(p));
		if (ess.length !== this.data.essentials.length) { this.data.essentials = ess; changed = true; }
		if (changed) { this.persist(); this.render(); }
	}

	// ---------- duplicate warning ----------

	private checkDuplicate(file: TFile | null) {
		if (!this.cfg.duplicateWarning || !file || this.switching || Date.now() < this.quietUntil) return;
		if (this.data.essentials.includes(file.path)) return;
		if (this.lastWarned === file.path) return;
		const hits: { ws: Workspace; id: string }[] = [];
		for (const ws of this.visible()) {
			if (ws.id === this.data.activeId) continue;
			const t = this.tabInfo(ws).tabs.find((t) => t.file === file.path);
			if (t) hits.push({ ws, id: t.id });
		}
		if (!hits.length) { this.lastWarned = null; return; }
		this.lastWarned = file.path;
		const names = hits.map((h) => `"${h.ws.name}"`).join(", ");
		const notice = new Notice(createFragment((f) => {
			f.createDiv({ text: `"${file.basename}" is also open in ${names}.` });
			const row = f.createDiv({ cls: "zen-ws-notice-actions" });
			const go = row.createEl("button", { text: `Go to ${hits[0].ws.name}` });
			go.onclick = async (e) => {
				e.stopPropagation();
				notice.hide();
				// Close the duplicate here, then jump to the existing tab.
				const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
				if (leaf && (leaf.view as any)?.file?.path === file.path) {
					this.movedIds.add((leaf as any).id);
					leaf.detach();
				}
				await this.jumpToTab(hits[0].ws, hits[0].id);
			};
			const keep = row.createEl("button", { text: "Keep both" });
			keep.onclick = (e) => { e.stopPropagation(); notice.hide(); };
		}), 8000);
	}

	// ---------- essentials ----------

	async toggleEssential(path: string) {
		const ess = this.data.essentials;
		this.data.essentials = ess.includes(path) ? ess.filter((p) => p !== path) : [...ess, path];
		await this.persist();
		this.render();
	}

	async moveEssential(path: string, dir: 1 | -1) {
		const ess = this.data.essentials;
		const i = ess.indexOf(path), j = i + dir;
		if (i < 0 || j < 0 || j >= ess.length) return;
		[ess[i], ess[j]] = [ess[j], ess[i]];
		await this.persist();
		this.render();
	}

	async openEssential(path: string) {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) { new Notice("That essential no longer exists."); return; }
		let existing: WorkspaceLeaf | null = null;
		this.app.workspace.iterateRootLeaves((l) => {
			if (!existing && l.getViewState().state?.file === path) existing = l;
		});
		if (existing) this.app.workspace.setActiveLeaf(existing, { focus: true });
		else await this.app.workspace.getLeaf("tab").openFile(file);
	}

	private updateEssentialHighlight() {
		const path = this.app.workspace.getActiveFile()?.path;
		this.stripEl?.querySelectorAll<HTMLElement>(".zen-ws-essential").forEach((el) =>
			el.toggleClass("is-active", el.dataset.path === path));
	}

	// ---------- time tracking ----------

	private tickTime() {
		if (!this.cfg.trackTime || this.switching) return;
		if (!document.hasFocus() || Date.now() - this.lastActivity > IDLE_AFTER_MS) return;
		const ws = this.current();
		if (!ws) return;
		const k = dayKey(new Date());
		ws.time ??= {};
		ws.time[k] = (ws.time[k] ?? 0) + TIME_TICK_S;
		if (Date.now() - this.lastTimeSave > 5 * 60 * 1000) this.persist();
	}

	private pruneTime() {
		const cutoff = dayKey(new Date(Date.now() - TIME_DAYS_KEPT * 864e5));
		for (const ws of this.data.workspaces) {
			for (const k of Object.keys(ws.time ?? {})) if (k < cutoff) delete ws.time![k];
		}
	}

	timeStats(ws: Workspace): { today: number; week: number } {
		const t = ws.time ?? {};
		const today = t[dayKey(new Date())] ?? 0;
		let week = 0;
		for (let i = 0; i < 7; i++) week += t[dayKey(new Date(Date.now() - i * 864e5))] ?? 0;
		return { today, week };
	}

	/** "5 tabs · 25m today · 2h 14m this week" */
	summary(ws: Workspace, count = this.tabInfo(ws).count): string {
		const parts = [`${count} tab${count === 1 ? "" : "s"}`];
		if (this.cfg.trackTime) {
			const { today, week } = this.timeStats(ws);
			if (today >= 60) parts.push(`${fmtDur(today)} today`);
			if (week >= 60) parts.push(`${fmtDur(week)} this week`);
		}
		return parts.join(" · ");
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
		document.body.toggleClass("zen-ws-bg", !!hsl && this.cfg.background);
		if (!hsl) {
			this.colorStyleEl?.remove();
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
		this.quietUntil = Date.now() + 1500;
		try {
			// Restore workspaces only; keep the current plugin settings.
			this.data = Object.assign(defaultData(), parsed, { settings: this.data.settings });
			if (!this.current() || this.current()!.archived) this.data.activeId = this.visible()[0]?.id ?? this.data.workspaces[0].id;
			const ws = this.current()!;
			this.applyAppearance(ws);
			await this.applyLayout(ws);
			this.applySidebars(ws);
			await this.saveData(this.data);
			new Notice(`Restored ${this.data.workspaces.length} workspace(s) from backup.`);
		} catch (e) {
			console.error("Zen Workspaces: restore failed", e);
			new Notice("Restore failed (see console). Your previous state was backed up first.");
		} finally {
			this.switching = false;
			this.snapshot = this.takeSnapshot();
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
		// Left ribbon; falls back to the bottom of the left sidebar only if the ribbon is hidden.
		const ribbonOn = (this.app.vault as any).getConfig?.("showRibbon") !== false;
		if (ribbonOn) {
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
					if ((e.target as HTMLElement).closest(".zen-ws-essentials")) return;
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

		this.renderEssentials(strip, vertical);
		for (const ws of this.visible()) this.renderButton(strip, ws, vertical);

		const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add" });
		add.setAttr("aria-label", "New workspace");
		setIcon(add, "plus");
		add.onclick = () => this.createWorkspace();
	}

	private renderEssentials(strip: HTMLElement, vertical: boolean) {
		const box = strip.createDiv({ cls: "zen-ws-essentials" });
		if (this.data.essentials.length === 0) box.addClass("is-empty");
		const hint = box.createDiv({ cls: "zen-ws-essentials-hint", attr: { "aria-label": "Drop here to add to essentials" } });
		setIcon(hint, "star");
		const activePath = this.app.workspace.getActiveFile()?.path;
		for (const path of this.data.essentials) {
			const name = basename(path);
			const el = box.createDiv({ cls: "zen-ws-essential", attr: { "aria-label": name, "data-tooltip-position": vertical ? "right" : "top" } });
			el.dataset.path = path;
			if (path === activePath) el.addClass("is-active");
			el.setText(initials(name));
			el.onclick = () => this.openEssential(path);
			el.oncontextmenu = (e) => {
				const menu = new Menu();
				menu.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => this.moveEssential(path, -1)));
				menu.addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => this.moveEssential(path, 1)));
				menu.addSeparator();
				menu.addItem((i) => i.setTitle("Remove from essentials").setIcon("x").onClick(() => this.toggleEssential(path)));
				menu.showAtMouseEvent(e);
			};
		}
		// Drop a tab or explorer file here to add it.
		box.addEventListener("dragover", (e) => {
			if (!this.draggedLeaf && !this.draggedFile) return;
			e.preventDefault();
			e.stopPropagation();
			setDropEffect(e);
			box.addClass("drop-into");
		});
		box.addEventListener("dragleave", () => box.removeClass("drop-into"));
		box.addEventListener("drop", (e) => {
			const path = this.draggedFile?.path ?? this.draggedLeaf?.getViewState().state?.file;
			if (!path) return;
			e.preventDefault();
			e.stopPropagation();
			box.removeClass("drop-into");
			if (!this.data.essentials.includes(path as string)) this.toggleEssential(path as string);
		});
		strip.createDiv({ cls: "zen-ws-divider" });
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
			this.hover.hide(true);
			const menu = new Menu();
			menu.addItem((i) => i.setTitle("Edit workspace…").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
			menu.addItem((i) => i.setTitle("Duplicate…").setIcon("copy").onClick(() => this.duplicateWorkspace(ws)));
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

		// Drag to reorder.
		btn.draggable = true;
		btn.addEventListener("dragstart", (e) => {
			this.dragWsId = ws.id;
			this.hover.hide(true);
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
			const kind = this.dragKind();
			if (!kind) return;
			e.preventDefault();
			e.stopPropagation();
			clear();
			if (kind === "reorder" && this.dragWsId) this.reorder(this.dragWsId, ws, this.dropAfter(e, btn, vertical));
			else if (kind === "tab" && this.draggedLeaf) this.moveLeafTo(this.draggedLeaf, ws);
			else if (kind === "file") {
				const file = this.draggedFile ?? (this.app as any).dragManager?.draggable?.file;
				if (file instanceof TFile) this.openFileIn(file, ws);
			}
			this.dragWsId = null;
			this.draggedLeaf = null;
			this.draggedFile = null;
		});
	}

	private dragKind(): "reorder" | "tab" | "file" | null {
		if (this.dragWsId) return "reorder";
		if (this.draggedLeaf) return "tab";
		if (this.draggedFile) return "file";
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
		this.addCommand({ id: "switch", name: "Switch workspace / find open tab…", callback: () => new WorkspaceSuggest(this.app, this).open() });
		this.addCommand({ id: "next", name: "Next workspace", callback: () => this.cycle(1) });
		this.addCommand({ id: "previous", name: "Previous workspace", callback: () => this.cycle(-1) });
		this.addCommand({ id: "recent", name: "Switch to last-used workspace (hold modifier for list)", callback: () => this.recent.trigger() });
		this.addCommand({ id: "new", name: "New workspace", callback: () => this.createWorkspace() });
		this.addCommand({
			id: "duplicate",
			name: "Duplicate current workspace (new workspace from current tabs)",
			callback: () => { const ws = this.current(); if (ws) this.duplicateWorkspace(ws); },
		});
		this.addCommand({
			id: "edit",
			name: "Edit current workspace (name / icon / color / theme)",
			callback: () => { const ws = this.current(); if (ws) this.editWorkspace(ws); },
		});
		this.addCommand({
			id: "archive",
			name: "Archive current workspace",
			callback: () => { const ws = this.current(); if (ws) this.archiveWorkspace(ws); },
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
			id: "reopen-closed",
			name: "Reopen recently closed tab in this workspace…",
			callback: () => {
				const ws = this.current();
				const list = ws ? this.closedTabs(ws) : [];
				if (!ws || list.length === 0) { new Notice("No recently closed tabs in this workspace."); return; }
				new ClosedSuggest(this.app, list, (c) => this.reopenClosed(ws, c)).open();
			},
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
			},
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
				callback: () => { const ws = this.visible()[n - 1]; if (ws) this.switchTo(ws.id); },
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
	private hideTimer = 0;
	constructor(private plugin: ZenWorkspaces) {}

	show(anchor: HTMLElement, ws: Workspace, vertical: boolean) {
		this.hide(true);
		this.open(anchor, ws, vertical);
	}

	/** Hide after a short grace period, so the mouse can travel from the icon into the card. */
	scheduleHide() {
		window.clearTimeout(this.hideTimer);
		this.hideTimer = window.setTimeout(() => this.hide(true), 140);
	}

	hide(now = false) {
		if (!now) return this.scheduleHide();
		window.clearTimeout(this.hideTimer);
		this.el?.remove();
		this.el = null;
	}

	private open(anchor: HTMLElement, ws: Workspace, vertical: boolean) {
		if (!anchor.isConnected) return;
		const p = this.plugin;
		const { count, tabs } = p.tabInfo(ws);
		const isCurrent = ws.id === p.data.activeId;
		const el = document.body.createDiv({ cls: "zen-ws-hover" });
		if (ws.appearance?.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
		el.addEventListener("mouseenter", () => window.clearTimeout(this.hideTimer));
		el.addEventListener("mouseleave", () => this.scheduleHide());

		const head = el.createDiv({ cls: "zen-ws-hover-head" });
		renderIcon(head.createDiv({ cls: "zen-ws-chip" }), ws);
		const text = head.createDiv();
		text.createDiv({ cls: "zen-ws-hover-name", text: ws.name + (isCurrent ? "  ·  current" : "") });
		text.createDiv({ cls: "zen-ws-hover-meta", text: p.summary(ws, count) });

		const body = el.createDiv({ cls: "zen-ws-hover-body" });
		if (tabs.length) {
			const ul = body.createEl("ul", { cls: "zen-ws-hover-tabs" });
			for (const t of tabs) {
				const li = ul.createEl("li", { cls: "zen-ws-hover-tab" });
				if (t.pinned) setIcon(li.createSpan({ cls: "zen-ws-hover-pin" }), "pin");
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
				setIcon(li.createSpan({ cls: "zen-ws-hover-pin" }), "rotate-ccw");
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
}

// ---------- recent (MRU) switcher ----------

/**
 * Tap the hotkey: jump to the last-used workspace. Hold the modifier and keep tapping:
 * an overlay lists workspaces by recency; release to switch. Esc cancels.
 */
class RecentSwitcher {
	private active = false;
	private idx = 0;
	private list: Workspace[] = [];
	private el: HTMLElement | null = null;
	private showTimer = 0;
	constructor(private plugin: ZenWorkspaces) {}

	trigger() {
		if (this.active) { this.move(1); return; }
		this.list = this.plugin.recentList();
		if (this.list.length < 2) return;
		this.active = true;
		this.idx = 1;
		window.addEventListener("keyup", this.onKeyUp, true);
		window.addEventListener("keydown", this.onKeyDown, true);
		window.addEventListener("blur", this.onBlur);
		this.showTimer = window.setTimeout(() => this.render(), 180);
	}

	private move(d: number) {
		const n = this.list.length;
		this.idx = (this.idx + d + n) % n;
		this.render();
	}

	private onKeyUp = (e: KeyboardEvent) => {
		if (!e.ctrlKey && !e.altKey && !e.metaKey) this.commit();
	};

	private onKeyDown = (e: KeyboardEvent) => {
		if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.end(); }
		else if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); this.move(1); }
		else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); this.move(-1); }
	};

	private onBlur = () => this.end();

	private commit() {
		const ws = this.list[this.idx];
		this.end();
		if (ws) this.plugin.switchTo(ws.id);
	}

	end() {
		if (!this.active) return;
		this.active = false;
		window.clearTimeout(this.showTimer);
		window.removeEventListener("keyup", this.onKeyUp, true);
		window.removeEventListener("keydown", this.onKeyDown, true);
		window.removeEventListener("blur", this.onBlur);
		this.el?.remove();
		this.el = null;
	}

	private render() {
		if (!this.active) return;
		window.clearTimeout(this.showTimer);
		if (!this.el) this.el = document.body.createDiv({ cls: "zen-ws-recent" });
		const el = this.el;
		el.empty();
		el.createDiv({ cls: "zen-ws-recent-title", text: "Recent workspaces" });
		this.list.forEach((ws, i) => {
			const row = el.createDiv({ cls: "zen-ws-recent-row" });
			if (i === this.idx) row.addClass("is-selected");
			if (ws.appearance?.accent) row.style.setProperty("--ws-color", ws.appearance.accent);
			renderIcon(row.createDiv({ cls: "zen-ws-chip" }), ws);
			row.createDiv({ cls: "zen-ws-recent-name", text: ws.name });
			if (i === 0) row.createDiv({ cls: "zen-ws-recent-meta", text: "current" });
		});
	}
}

// ---------- layout helpers ----------

/** A main-area layout with a single empty tab. */
function emptyMain(): { main: any; active: string } {
	const leafId = rid();
	return {
		main: { id: rid(), type: "split", direction: "vertical", children: [{ id: rid(), type: "tabs", children: [blankLeaf(leafId)] }] },
		active: leafId,
	};
}

function blankLeaf(id = rid()) {
	return { id, type: "leaf", state: { type: "empty", state: {} } };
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

function eachLeaf(node: any, cb: (leaf: any) => void) {
	if (!node) return;
	if (node.type === "leaf") { cb(node); return; }
	for (const c of node.children ?? []) eachLeaf(c, cb);
}

/** Make `leafId` the selected tab in its tab group. */
function selectInLayout(node: any, leafId: string) {
	if (!node) return;
	if (node.type === "tabs") {
		const i = (node.children ?? []).findIndex((c: any) => c.id === leafId);
		if (i >= 0) node.currentTab = i;
	}
	for (const c of node.children ?? []) selectInLayout(c, leafId);
}

/** Remove saved leaves matching `pred` from a workspace. Returns true if anything was removed. */
function removeLeaves(ws: Workspace, pred: (leaf: any) => boolean): boolean {
	let removed = false;
	const walk = (n: any) => {
		if (!n) return;
		if (n.type === "tabs") {
			const before = n.children.length;
			n.children = n.children.filter((c: any) => !(c.type === "leaf" && pred(c)));
			if (n.children.length !== before) {
				removed = true;
				if (n.children.length === 0) n.children.push(blankLeaf());
				n.currentTab = Math.min(n.currentTab ?? 0, n.children.length - 1);
			}
			return;
		}
		for (const c of n.children ?? []) walk(c);
	};
	walk(ws.main);
	if (removed) {
		let found = false;
		let first: string | null = null;
		eachLeaf(ws.main, (l) => { first ??= l.id; if (l.id === ws.active) found = true; });
		if (!found) ws.active = first;
	}
	return removed;
}

/** Deep-copy a layout with fresh ids; returns old→new id map. */
function cloneWithNewIds(node: any): { node: any; ids: Map<string, string> } {
	const ids = new Map<string, string>();
	const copy = JSON.parse(JSON.stringify(node));
	const walk = (n: any) => {
		if (!n || typeof n !== "object") return;
		if (typeof n.id === "string" && n.type) { const nid = rid(); ids.set(n.id, nid); n.id = nid; }
		for (const c of n.children ?? []) walk(c);
	};
	walk(copy);
	return { node: copy, ids };
}

function sideState(split: any): SideState | undefined {
	if (!split) return undefined;
	const groups: any[] = (split.children ?? []).filter((g: any) => Array.isArray(g.children));
	return {
		collapsed: !!split.collapsed,
		size: typeof split.size === "number" ? split.size : undefined,
		active: groups.map((g) => g.children?.[g.currentTab]?.view?.getViewType?.() ?? null),
	};
}

function applySideState(split: any, st?: SideState) {
	if (!split || !st) return;
	const groups: any[] = (split.children ?? []).filter((g: any) => Array.isArray(g.children));
	st.active.forEach((type, i) => {
		const g = groups[i];
		if (!g || !type) return;
		const idx = g.children.findIndex((l: any) => l.view?.getViewType?.() === type);
		if (idx < 0 || idx === g.currentTab) return;
		if (typeof g.selectTab === "function") g.selectTab(g.children[idx]);
		else if (typeof g.selectTabIndex === "function") g.selectTabIndex(idx);
	});
	if (st.size && typeof split.setSize === "function" && Math.abs((split.size ?? 0) - st.size) > 1) split.setSize(st.size);
	if (st.collapsed !== !!split.collapsed) st.collapsed ? split.collapse?.() : split.expand?.();
}

function setDropEffect(e: DragEvent) {
	// The drop is refused unless dropEffect is one the drag source allows (explorer drags don't allow "move").
	if (!e.dataTransfer) return;
	const allowed = e.dataTransfer.effectAllowed.toLowerCase();
	e.dataTransfer.dropEffect = /move|all|uninitialized/.test(allowed) ? "move" : allowed.includes("copy") ? "copy" : "link";
}

// ---------- small helpers ----------

function leafTitle(leaf: any): string {
	const s = leaf.state ?? {};
	if (s.title) return s.title;
	const file: string | undefined = s.state?.file;
	if (file) return basename(file);
	if (s.type === "empty") return "New tab";
	return s.type ?? "Tab";
}

const basename = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

const initials = (name: string) =>
	name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "?";

const pad = (n: number) => String(n).padStart(2, "0");

const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function timestamp(): string {
	const d = new Date();
	return `${dayKey(d)}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function fmtDur(sec: number): string {
	const m = Math.floor(sec / 60);
	if (m < 60) return `${m}m`;
	return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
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
	el.setText(initials(ws.name));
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

type SwitchItem =
	| { kind: "ws"; ws: Workspace }
	| { kind: "tab"; ws: Workspace; tab: TabEntry };

class WorkspaceSuggest extends SuggestModal<SwitchItem> {
	constructor(app: App, private plugin: ZenWorkspaces, private onPick?: (ws: Workspace) => void) {
		super(app);
		this.modalEl.addClass("zen-ws-switcher");
		this.setPlaceholder(onPick ? "Move tab to workspace…" : "Switch workspace, or type to find an open tab…");
		this.setInstructions([
			{ command: "1–9", purpose: "jump" },
			{ command: "↵", purpose: onPick ? "move here" : "switch" },
			{ command: "esc", purpose: "close" },
		]);
		// Number keys jump straight to a workspace (when the search box is empty).
		this.inputEl.addEventListener("keydown", (e) => {
			if (!/^[1-9]$/.test(e.key) || this.inputEl.value !== "") return;
			const ws = this.plugin.visible()[Number(e.key) - 1];
			if (!ws) return;
			e.preventDefault();
			this.close();
			this.onChooseSuggestion({ kind: "ws", ws });
		});
	}
	getSuggestions(q: string): SwitchItem[] {
		const vis = this.plugin.visible();
		if (!q.trim()) return vis.map((ws) => ({ kind: "ws", ws }));
		const match = prepareFuzzySearch(q.trim());
		const scored: { item: SwitchItem; score: number }[] = [];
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
	renderSuggestion(item: SwitchItem, el: HTMLElement) {
		const { ws } = item;
		el.addClass("zen-ws-suggestion");
		if (ws.appearance?.accent) el.style.setProperty("--ws-color", ws.appearance.accent);
		renderIcon(el.createDiv({ cls: "zen-ws-chip" }), ws);
		const body = el.createDiv({ cls: "zen-ws-suggestion-body" });
		const cur = ws.id === this.plugin.data.activeId;
		if (item.kind === "ws") {
			body.createDiv({ cls: "zen-ws-suggestion-name", text: ws.name });
			body.createDiv({ cls: "zen-ws-suggestion-meta", text: this.plugin.summary(ws) + (cur ? " · current" : "") });
			const idx = this.plugin.visible().indexOf(ws);
			if (idx < 9) el.createEl("kbd", { cls: "zen-ws-suggestion-key", text: String(idx + 1) });
		} else {
			body.createDiv({ cls: "zen-ws-suggestion-name", text: item.tab.title });
			body.createDiv({ cls: "zen-ws-suggestion-meta", text: `Open tab in ${ws.name}${cur ? " (current)" : ""}` });
		}
	}
	onChooseSuggestion(item: SwitchItem) {
		if (item.kind === "tab") { this.plugin.jumpToTab(item.ws, item.tab.id); return; }
		if (this.onPick) this.onPick(item.ws);
		else this.plugin.switchTo(item.ws.id);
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

class ClosedSuggest extends SuggestModal<ClosedTab> {
	constructor(app: App, private items: ClosedTab[], private onPick: (c: ClosedTab) => void) {
		super(app);
		this.setPlaceholder("Reopen a recently closed tab…");
	}
	getSuggestions(q: string) {
		return this.items.filter((c) => c.title.toLowerCase().includes(q.toLowerCase()));
	}
	renderSuggestion(c: ClosedTab, el: HTMLElement) {
		el.createDiv({ text: c.title });
		const mins = Math.round((Date.now() - c.at) / 60000);
		el.createDiv({ cls: "zen-ws-suggestion-meta", text: mins < 1 ? "just now" : mins < 60 ? `${mins}m ago` : `${fmtDur(mins * 60)} ago` });
	}
	onChooseSuggestion(c: ClosedTab) {
		this.onPick(c);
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
			setTimeout(() => { t.inputEl.focus(); t.inputEl.select(); }, 0);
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
		new Setting(c).setName("Color").setDesc("Tints the icon and background, and (if enabled in settings) Obsidian's accent.");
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

		const chipFor = (ws: Workspace) => {
			const chip = createDiv({ cls: "zen-ws-chip" });
			if (ws.appearance?.accent) chip.style.setProperty("--ws-color", ws.appearance.accent);
			renderIcon(chip, ws);
			return chip;
		};

		// Workspaces list.
		new Setting(c).setName("Workspaces").setHeading();
		const vis = p.visible();
		vis.forEach((ws, i) => {
			const cur = ws.id === p.data.activeId;
			const row = new Setting(c).setName(ws.name).setDesc(p.summary(ws) + (cur ? " · current" : ""));
			row.settingEl.prepend(chipFor(ws));
			row
				.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0)
					.onClick(async () => { await p.moveWorkspace(ws, -1); this.display(); }))
				.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === vis.length - 1)
					.onClick(async () => { await p.moveWorkspace(ws, 1); this.display(); }))
				.addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(async () => { await p.editWorkspace(ws); this.display(); }))
				.addExtraButton((b) => b.setIcon("copy").setTooltip("Duplicate").onClick(async () => { await p.duplicateWorkspace(ws); this.display(); }))
				.addExtraButton((b) => b.setIcon("archive").setTooltip("Archive").onClick(async () => { await p.archiveWorkspace(ws); this.display(); }))
				.addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(async () => { await p.deleteWorkspace(ws); this.display(); }));
		});
		new Setting(c).addButton((b) => b.setButtonText("New workspace").setCta().onClick(async () => {
			await p.createWorkspace(false);
			this.display();
		}));

		const archived = p.data.workspaces.filter((w) => w.archived);
		if (archived.length) {
			new Setting(c).setName("Archived").setHeading();
			for (const ws of archived) {
				const row = new Setting(c).setName(ws.name).setDesc(p.summary(ws));
				row.settingEl.prepend(chipFor(ws));
				row
					.addButton((b) => b.setButtonText("Unarchive").onClick(async () => { await p.unarchiveWorkspace(ws); this.display(); }))
					.addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(async () => { await p.deleteWorkspace(ws); this.display(); }));
			}
		}

		// Essentials.
		new Setting(c).setName("Essentials").setHeading();
		new Setting(c).setDesc("Notes pinned to the top of the strip in every workspace. Add one by dragging a tab or file onto the ★ area, from a file's right-click menu, or with the \"Add / remove current note from essentials\" command.");
		for (const path of p.data.essentials) {
			new Setting(c).setName(basename(path)).setDesc(path)
				.addExtraButton((b) => b.setIcon("x").setTooltip("Remove").onClick(async () => { await p.toggleEssential(path); this.display(); }));
		}

		const toggle = (name: string, desc: string, key: keyof Settings) =>
			new Setting(c).setName(name).setDesc(desc).addToggle((t) =>
				t.setValue(s[key] as boolean).onChange(async (v) => {
					(s as any)[key] = v;
					await p.persist();
					p.refresh();
				})
			);

		new Setting(c).setName("Switcher").setHeading();
		toggle("Hover card", "Show a workspace's tabs when you hover its icon. Click a tab to jump straight to it.", "hoverCard");
		toggle("Duplicate tab warning", "Warn when you open a note that's already open in another workspace.", "duplicateWarning");

		new Setting(c).setName("Switching").setHeading();
		toggle("Show name on switch", "Briefly flash the workspace name in the middle of the screen.", "flashName");
		toggle("Switch animation", "A quick slide/fade of the tab area so switching reads as moving.", "animate");
		toggle("Per-workspace sidebars", "Each workspace remembers which sidebar panels are showing, whether the sidebars are collapsed, and their width.", "perWorkspaceSidebars");

		new Setting(c).setName("Color & theme").setHeading();
		toggle("Use workspace color as accent", "Also recolor Obsidian's accent (links, buttons, checkboxes).", "colorAsAccent");
		toggle("Workspace background", "A faint gradient of the workspace color behind the ribbon and sidebars.", "background");
		new Setting(c).setName("Background strength").addSlider((sl) => sl
			.setLimits(3, 30, 1).setValue(s.backgroundStrength).setDynamicTooltip()
			.onChange(async (v) => { s.backgroundStrength = v; await p.persist(); p.refresh(); }));
		const def = p.data.defaultAppearance;
		new Setting(c)
			.setName("Default theme")
			.setDesc(`Workspaces without their own theme use: ${def?.theme || "Obsidian default"} (${def?.mode === "moonstone" ? "light" : "dark"}).`)
			.addButton((b) => b.setButtonText("Use current theme").onClick(async () => { await p.setDefaultThemeFromCurrent(); this.display(); }));

		new Setting(c).setName("Time").setHeading();
		toggle("Track time per workspace", "Counts active time (Obsidian focused, not idle for 3+ min). Shown in the hover card, switcher and here.", "trackTime");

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
