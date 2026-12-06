import {
	App, Menu, Modal, Notice, Plugin, PluginSettingTab, Setting, SuggestModal, TFile, WorkspaceLeaf,
	debounce, getIconIds, prepareFuzzySearch, setIcon,
} from "obsidian";

// ============================================================
// Types
// ============================================================

interface Appearance {
	/** Community theme name. undefined = use default; "" = Obsidian's built-in theme. */
	theme?: string;
	/** "obsidian" (dark) | "moonstone" (light). undefined = use default. */
	mode?: string;
	/** Workspace color (hex). Tints the icon and optionally Obsidian's accent. */
	accent?: string;
}

interface ClosedTab {
	state: any;
	title: string;
	at: number;
}

/** What a sidebar is showing. We don't rebuild sidebar views; we only re-select and resize. */
interface SideState {
	collapsed: boolean;
	size?: number;
	/** Active view type in each tab group of the sidebar, in order. */
	active: (string | null)[];
}

interface Workspace {
	id: string;
	name: string;
	/** Icon id ("lucide-book" / "book") or a short text/emoji. Empty = initials. */
	icon: string;
	/** Serialized main-area layout (workspace.getLayout().main). null = never opened. */
	main: any | null;
	active: string | null;
	appearance?: Appearance;
	archived?: boolean;
	/** Recently closed tabs, newest first. */
	closed?: ClosedTab[];
	/** Seconds of active use per day, keyed "YYYY-MM-DD". */
	time?: Record<string, number>;
	sidebars?: { left?: SideState; right?: SideState };
	/** Scroll / cursor position per tab (leaf id → leaf.getEphemeralState()). */
	eState?: Record<string, any>;
}

interface Settings {
	hoverCard: boolean;
	duplicateWarning: boolean;
	flashName: boolean;
	animate: boolean;
	perWorkspaceSidebars: boolean;
	colorAsAccent: boolean;
	trackTime: boolean;
	/** How many other workspaces keep their tabs loaded in memory, for instant switching. 0 = none. */
	keepLoaded: number;
}

type BoolSetting = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

interface PluginData {
	workspaces: Workspace[];
	activeId: string | null;
	/** Theme + mode for workspaces that don't set their own. */
	defaultAppearance?: { theme: string; mode: string };
	settings: Settings;
	/** Workspace ids, most recently used first. */
	mru: string[];
}

interface TabEntry {
	id: string;
	title: string;
	type: string;
	file?: string;
	pinned: boolean;
}

// ============================================================
// Constants
// ============================================================

const DEFAULT_SETTINGS: Settings = {
	hoverCard: true,
	duplicateWarning: true,
	flashName: true,
	animate: true,
	perWorkspaceSidebars: true,
	colorAsAccent: true,
	trackTime: true,
	keepLoaded: 3,
};

const defaultData = (): PluginData => ({ workspaces: [], activeId: null, settings: { ...DEFAULT_SETTINGS }, mru: [] });

const BACKUP_EVERY_MS = 30 * 60_000;
const BACKUPS_KEPT = 30;
const CLOSED_KEPT = 10;
/** Wait this long after the last tab change before writing data.json (it lives in a synced vault). */
const AUTOSAVE_DELAY_MS = 1500;
const TIME_TICK_S = 30;
const TIME_SAVE_EVERY_MS = 5 * 60_000;
const IDLE_AFTER_MS = 3 * 60_000;
const TIME_DAYS_KEPT = 90;
const DAY_MS = 86_400_000;
const WHEEL_COOLDOWN_MS = 180;

const PRESET_COLORS = ["#e11d48", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#0ea5e9", "#6366f1", "#a855f7", "#ec4899", "#64748b"];

const POPULAR_ICONS = [
	"home", "briefcase", "book", "book-open", "graduation-cap", "flask-conical", "brain", "lightbulb",
	"code", "terminal", "cpu", "database", "pen-tool", "palette", "music", "camera", "film", "gamepad-2",
	"heart", "star", "sparkles", "zap", "flame", "leaf", "sun", "moon", "coffee", "globe", "map", "plane",
	"dumbbell", "target", "rocket", "calendar", "clock", "inbox", "archive", "folder", "file-text",
	"list-todo", "check-square", "users", "user", "message-circle", "mail", "bookmark", "tag", "layers",
	"box", "wallet", "shopping-cart", "landmark", "scale", "microscope", "calculator", "sigma",
];

// ============================================================
// Plugin
// ============================================================

export default class ZenWorkspaces extends Plugin {
	data!: PluginData;
	private switching = false;
	private stripEl: HTMLElement | null = null;
	private statusEl!: HTMLElement;
	private flashEl: HTMLElement | null = null;
	private animTimer = 0;
	private lastWheel = 0;
	private hover = new HoverCard(this);
	private recent = new RecentSwitcher(this);
	private lastBackup = 0;

	// drag & drop
	private dragWsId: string | null = null;
	private draggedLeaf: WorkspaceLeaf | null = null;
	private draggedFile: TFile | null = null;

	// recently-closed tracking
	/** Open tabs in the current workspace as of the last layout change. */
	private snapshot = new Map<string, { state: any; title: string }>();
	/** Leaf ids that left on purpose (moved / deduplicated), so they aren't recorded as closed. */
	private movedIds = new Set<string>();

	// duplicate warning
	/** Restoring a layout fires file-open; don't warn during that window. */
	private quietUntil = 0;
	private lastWarned: string | null = null;

	// time tracking
	private lastActivity = Date.now();
	private lastSave = Date.now();

	// saving
	/** JSON of what's on disk, so unchanged data isn't rewritten (fewer Google Drive uploads / conflicts). */
	private lastWritten = "";

	// instant switching
	/** Detached, still-loaded main areas of other workspaces (workspace id → root split), oldest first. */
	private loaded = new Map<string, any>();

	// scroll / cursor restore for tabs that load later (background tabs are deferred)
	private pendingEState = new Map<string, any>();

	private autoSave = debounce(() => {
		if (this.switching) return;
		this.captureCurrent();
		this.persist();
	}, AUTOSAVE_DELAY_MS, true);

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
		this.statusEl.setAttr("aria-label", "Switch workspace");
		this.statusEl.onclick = () => new WorkspaceSuggest(this.app, this).open();

		this.addSettingTab(new ZenSettingTab(this.app, this));
		this.registerCommands();

		this.app.workspace.onLayoutReady(async () => {
			this.data.defaultAppearance ??= this.readAppearance();
			if (this.data.workspaces.length === 0) {
				const ws = this.makeWorkspace("Main");
				this.data.workspaces.push(ws);
				this.data.activeId = ws.id;
				this.captureCurrent();
			}
			if (!this.current() || this.current()!.archived) {
				const first = this.visible()[0] ?? this.data.workspaces[0];
				if (first.archived) delete first.archived;
				this.data.activeId = first.id;
			}
			this.touchMru(this.data.activeId!);
			await this.backup("startup");
			await this.persist();
			this.applyAppearance(this.current()!);
			this.snapshot = this.takeSnapshot();
			this.quietUntil = Date.now() + 1500;
			this.render();
			this.restoreEState(this.current()!);

			this.registerEvent(this.app.workspace.on("layout-change", () => {
				if (!this.stripEl?.isConnected) this.render();
				this.trackClosed();
				this.autoSave();
			}));
			this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => this.applyPendingEState(leaf)));
			this.registerEvent(this.app.workspace.on("file-open", (file) => this.checkDuplicate(file)));
			// Theme / light-dark changed from Obsidian's own settings: remember it for this workspace.
			this.registerEvent(this.app.workspace.on("css-change", () => this.adoptAppearance()));
			this.registerEvent(this.app.workspace.on("quit", () => {
				if (this.switching) return;
				this.autoSave.cancel();
				this.captureCurrent();
				this.saveNow();
			}));
			// Obsidian can rebuild the ribbon without a layout change; re-attach if so.
			this.registerInterval(window.setInterval(() => { if (!this.stripEl?.isConnected) this.render(); }, 2000));
			this.registerInterval(window.setInterval(() => this.tickTime(), TIME_TICK_S * 1000));
		});

		// Keep saved tabs in other workspaces pointing at the right files.
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onRename(file.path, oldPath)));
		this.registerEvent(this.app.vault.on("delete", (file) => this.onDelete(file.path)));

		// User activity, for time tracking.
		const markActive = () => { this.lastActivity = Date.now(); };
		for (const ev of ["keydown", "mousedown", "wheel", "mousemove"] as const) {
			this.registerDomEvent(document, ev, markActive, { passive: true });
		}

		// Remember which tab / explorer file is being dragged, so it can be dropped onto a workspace icon.
		this.registerDomEvent(document, "dragstart", (e) => {
			this.draggedLeaf = null;
			this.draggedFile = null;
			const target = e.target as HTMLElement | null;
			const header = target?.closest?.(".workspace-tab-header");
			if (header) {
				this.app.workspace.iterateRootLeaves((l) => { if ((l as any).tabHeaderEl === header) this.draggedLeaf = l; });
				return;
			}
			const path = target?.closest?.("[data-path]")?.getAttribute("data-path");
			const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
			if (file instanceof TFile) this.draggedFile = file;
		}, { capture: true });
		this.registerDomEvent(document, "dragend", () => { this.draggedLeaf = null; this.draggedFile = null; }, { capture: true });
	}

	onunload() {
		this.autoSave.cancel();
		if (!this.switching && this.current()) {
			this.captureCurrent();
			this.saveNow();
		}
		window.clearTimeout(this.animTimer);
		this.unloadAll();
		this.stripEl?.remove();
		this.applyAccent(undefined);
		this.flashEl?.remove();
		this.hover.hide();
		this.recent.end();
	}

	// ============================================================
	// State
	// ============================================================

	current(): Workspace | undefined {
		return this.data.workspaces.find((w) => w.id === this.data.activeId);
	}

	/** Non-archived workspaces, in strip order. */
	visible(): Workspace[] {
		return this.data.workspaces.filter((w) => !w.archived);
	}

	/** Visible workspaces, most recently used first. */
	recentList(): Workspace[] {
		const byId = new Map(this.visible().map((w) => [w.id, w]));
		const out: Workspace[] = [];
		for (const id of this.data.mru) {
			const w = byId.get(id);
			if (w) { out.push(w); byId.delete(id); }
		}
		return out.concat([...byId.values()]);
	}

	private touchMru(id: string) {
		this.data.mru = [id, ...this.data.mru.filter((x) => x !== id)];
	}

	private makeWorkspace(name: string, icon = "", appearance: Appearance = {}): Workspace {
		return { id: rid(), name, icon, main: null, active: null, appearance };
	}

	/** Save the live layout (and sidebars) into the current workspace. */
	captureCurrent() {
		const ws = this.current();
		if (!ws) return;
		const layout = this.app.workspace.getLayout();
		ws.main = layout.main;
		ws.active = (layout.active as string) ?? null;
		if (this.cfg.perWorkspaceSidebars) {
			ws.sidebars = { left: sideState(this.app.workspace.leftSplit), right: sideState(this.app.workspace.rightSplit) };
		}
		ws.eState = this.readEState(ws.eState ?? {});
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
	private saveNow() {
		const json = JSON.stringify(this.data);
		if (json === this.lastWritten) return;
		try {
			const full = (this.app.vault.adapter as any).getFullPath?.(`${this.manifest.dir}/data.json`);
			const fs = (window as any).require?.("fs");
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
	private readEState(prev: Record<string, any>): Record<string, any> {
		const out: Record<string, any> = {};
		this.app.workspace.iterateRootLeaves((leaf) => {
			const id = (leaf as any).id as string;
			// Not shown since it was restored: what's waiting is more accurate than the live view.
			if (this.pendingEState.has(id)) {
				out[id] = this.pendingEState.get(id);
				return;
			}
			if ((leaf as any).isDeferred) {
				if (prev[id]) out[id] = prev[id];
				return;
			}
			try {
				const s = leaf.getEphemeralState();
				if (s && Object.keys(s).length) out[id] = JSON.parse(JSON.stringify(s));
			} catch { /* view without ephemeral state */ }
		});
		return out;
	}

	/** Put tabs back where they were. Background tabs get theirs when they're first shown. */
	private restoreEState(ws: Workspace) {
		this.pendingEState.clear();
		const saved = ws.eState ?? {};
		this.app.workspace.iterateRootLeaves((leaf) => {
			const s = saved[(leaf as any).id];
			if (!s) return;
			// Hidden tabs (background tab in a group, or not loaded yet) get theirs when first shown.
			const l = leaf as any;
			if (l.isDeferred || (l.isVisible && !l.isVisible())) this.pendingEState.set(l.id, s);
			else setEState(leaf, s);
		});
	}

	private async applyPendingEState(leaf: WorkspaceLeaf | null) {
		const id = (leaf as any)?.id;
		if (!leaf || !this.pendingEState.has(id)) return;
		const s = this.pendingEState.get(id);
		this.pendingEState.delete(id);
		try { await (leaf as any).loadIfDeferred?.(); } catch { return; }
		setEState(leaf, s);
	}

	/** Tabs of a workspace (read live for the current one). */
	tabInfo(ws: Workspace): TabEntry[] {
		const main = ws.id === this.data.activeId ? this.app.workspace.getLayout().main : ws.main;
		const tabs: TabEntry[] = [];
		eachLeaf(main, (l) => tabs.push({
			id: l.id, title: leafTitle(l), type: l.state?.type ?? "", file: l.state?.state?.file, pinned: !!(l.pinned || l.state?.pinned),
		}));
		return tabs;
	}

	/** "5 tabs · 25m today · 2h 14m this week · current" */
	summary(ws: Workspace): string {
		const parts = [plural(this.tabInfo(ws).length, "tab")];
		if (this.cfg.trackTime) {
			const { today, week } = this.timeStats(ws);
			if (today >= 60) parts.push(`${fmtDur(today)} today`);
			if (week >= 60) parts.push(`${fmtDur(week)} this week`);
		}
		if (ws.id === this.data.activeId) parts.push("current");
		return parts.join(" · ");
	}

	// ============================================================
	// Switching
	// ============================================================

	async switchTo(id: string) {
		if (this.switching || id === this.data.activeId) return;
		const target = this.data.workspaces.find((w) => w.id === id);
		if (!target) return;
		const list = this.visible();
		const dir = list.indexOf(target) > list.findIndex((w) => w.id === this.data.activeId) ? 1 : -1;

		this.switching = true;
		this.autoSave.cancel();
		this.hover.hide();
		this.quietUntil = Date.now() + 1000;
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
			new Notice("Zen Workspaces: couldn't switch workspace (see console).");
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
	private async enter(ws: Workspace, leavingId: string | null = null) {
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
			// Obsidian's own path: rebuilds everything, sidebars included.
			const layout = this.app.workspace.getLayout();
			layout.main = ws.main;
			if (ws.active) layout.active = ws.active;
			await this.app.workspace.changeLayout(layout);
		}
		if (fresh) this.captureCurrent();
		// Always restore: even a still-loaded workspace loses its scroll position when its
		// tabs are taken off the page and put back.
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
	private async swapMain(ws: Workspace, keepId: string | null): Promise<boolean> {
		const w = this.app.workspace as any;
		const old = w.rootSplit;
		if (typeof w.deserializeLayout !== "function" || !old?.containerEl?.parentElement) return false;

		let next = this.loaded.get(ws.id);
		if (!next) {
			next = await w.deserializeLayout(structuredClone(ws.main), "root");
			if (!next?.containerEl) return false;
			if (next.direction !== "vertical") {
				next.setDirection?.("vertical");
				next.recomputeChildrenDimensions?.();
			}
		}

		// Commit. Nothing below should throw in practice; if it does, the caller falls back to a full reload.
		this.loaded.delete(ws.id);
		old.containerEl.replaceWith(next.containerEl);
		w.rootSplit = next;

		let leaf = ws.active ? this.app.workspace.getLeafById(ws.active) : null;
		if (!leaf || leaf.getRoot() !== next) leaf = this.app.workspace.getMostRecentLeaf(next);
		if (leaf) this.app.workspace.setActiveLeaf(leaf, { focus: true });

		const loads: Promise<unknown>[] = [];
		this.app.workspace.iterateRootLeaves((l: any) => {
			if (l.isVisible?.()) loads.push(Promise.resolve(l.loadIfDeferred?.()).catch((e) => console.error("Zen Workspaces: tab failed to load", e)));
		});
		await Promise.all(loads);
		next.recomputeChildrenDimensions?.();

		if (keepId && keepId !== ws.id && this.cfg.keepLoaded > 0) {
			this.loaded.set(keepId, old);
			this.trimCache();
		} else {
			void unloadRoot(old);
		}

		if (typeof w.onLayoutChange === "function") w.onLayoutChange();
		else this.app.workspace.trigger("layout-change");
		w.requestActiveLeafEvents?.();
		this.app.workspace.trigger("resize");
		return true;
	}

	/** Unload background workspaces beyond the "keep loaded" limit, least recently used first. */
	trimCache() {
		while (this.loaded.size > this.cfg.keepLoaded) {
			const [id, root] = this.loaded.entries().next().value!;
			this.loaded.delete(id);
			void unloadRoot(root);
		}
	}

	/** Forget a background workspace's loaded tabs (its saved layout was changed directly). */
	private evict(id: string) {
		const root = this.loaded.get(id);
		if (!root) return;
		this.loaded.delete(id);
		void unloadRoot(root);
	}

	private unloadAll() {
		for (const root of this.loaded.values()) void unloadRoot(root);
		this.loaded.clear();
		this.pendingEState.clear();
	}

	/** Switch to a workspace and focus one of its tabs. */
	async jumpToTab(ws: Workspace, leafId: string) {
		this.hover.hide();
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

	async duplicateWorkspace(src: Workspace) {
		if (src.id === this.data.activeId) this.captureCurrent();
		const res = await editWorkspaceDialog(this, "Duplicate workspace", {
			name: `${src.name} copy`, icon: src.icon, appearance: { ...src.appearance },
		});
		if (!res) return;
		const ws = this.makeWorkspace(res.name, res.icon, res.appearance);
		if (src.main) {
			const { node, ids } = cloneWithNewIds(src.main);
			ws.main = node;
			ws.active = src.active ? ids.get(src.active) ?? null : null;
			if (src.eState) {
				const mapped: Record<string, any> = {};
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

	async editWorkspace(ws: Workspace) {
		const res = await editWorkspaceDialog(this, "Edit workspace", { name: ws.name, icon: ws.icon, appearance: ws.appearance ?? {} });
		if (!res) return;
		Object.assign(ws, res);
		await this.persist();
		if (ws.id === this.data.activeId) this.applyAppearance(ws);
		this.render();
	}

	/** If `ws` is current, switch to the most recent other workspace. False if there's nowhere to go. */
	private async leave(ws: Workspace): Promise<boolean> {
		if (ws.id !== this.data.activeId) return true;
		const other = this.recentList().find((w) => w.id !== ws.id);
		if (!other) return false;
		await this.switchTo(other.id);
		return true;
	}

	async deleteWorkspace(ws: Workspace): Promise<boolean> {
		if (!ws.archived && this.visible().length < 2) {
			new Notice("Can't delete the only workspace.");
			return false;
		}
		const ok = await confirmDialog(this.app, `Delete "${ws.name}"?`,
			`Its ${plural(this.tabInfo(ws).length, "tab")} will be closed. A backup is taken first, so you can restore it.`, "Delete");
		if (!ok) return false;
		await this.backup("before-delete");
		if (!(await this.leave(ws))) return false;
		this.evict(ws.id);
		this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
		this.data.mru = this.data.mru.filter((id) => id !== ws.id);
		await this.persist();
		this.render();
		return true;
	}

	async setArchived(ws: Workspace, archived: boolean) {
		if (archived) {
			if (this.visible().length < 2) { new Notice("Can't archive the only workspace."); return; }
			if (!(await this.leave(ws))) return;
			this.evict(ws.id);
		}
		ws.archived = archived || undefined;
		await this.persist();
		this.render();
		if (archived) new Notice(`Archived "${ws.name}". Find it in Settings → Zen Workspaces.`);
	}

	/** Swap with the neighbouring visible workspace. */
	async moveWorkspace(ws: Workspace, dir: 1 | -1) {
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
	async reorder(id: string, target: Workspace, after: boolean) {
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
	private addTabTo(target: Workspace, state: any, pinned = false): string {
		this.evict(target.id); // its loaded copy would be missing the new tab
		target.main ??= emptyMain().main;
		let tabs = findFirstTabs(target.main);
		if (!tabs) {
			target.main = emptyMain().main;
			tabs = findFirstTabs(target.main)!;
		}
		// Drop placeholder "New tab"s so the added tab doesn't sit next to an empty one.
		tabs.children = tabs.children.filter((c: any) => c.state?.type !== "empty");
		const leafId = rid();
		const leafNode: any = { id: leafId, type: "leaf", state };
		if (pinned) leafNode.pinned = true;
		tabs.children.push(leafNode);
		tabs.currentTab = tabs.children.length - 1;
		target.active = leafId;
		return leafId;
	}

	async moveLeafTo(leaf: WorkspaceLeaf, target: Workspace) {
		if (target.id === this.data.activeId) return;
		const state = leaf.getViewState();
		const newId = this.addTabTo(target, state, !!(leaf as any).pinned);
		try {
			const eState = leaf.getEphemeralState();
			if (eState && Object.keys(eState).length) {
				target.eState ??= {};
				target.eState[newId] = JSON.parse(JSON.stringify(eState));
			}
		} catch { /* view without ephemeral state */ }
		if (state.type !== "empty") this.movedIds.add((leaf as any).id);
		leaf.detach();
		this.captureCurrent();
		await this.persist();
		this.render();
		new Notice(`Moved tab to "${target.name}"`);
	}

	async openFileIn(file: TFile, target: Workspace) {
		if (target.id === this.data.activeId) {
			await this.app.workspace.getLeaf("tab").openFile(file);
			return;
		}
		const type = (this.app as any).viewRegistry?.getTypeByExtension?.(file.extension) ?? "markdown";
		this.addTabTo(target, { type, state: { file: file.path }, title: file.basename });
		await this.persist();
		this.render();
		new Notice(`Opened "${file.basename}" in "${target.name}"`);
	}

	closeUnpinned() {
		const leaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateRootLeaves((l) => { if (!(l as any).pinned) leaves.push(l); });
		for (const l of leaves) l.detach();
	}

	// ============================================================
	// Recently closed
	// ============================================================

	private takeSnapshot() {
		const m = new Map<string, { state: any; title: string }>();
		this.app.workspace.iterateRootLeaves((l) => {
			const state = l.getViewState();
			if (state.type !== "empty") m.set((l as any).id, { state, title: l.getDisplayText() });
		});
		return m;
	}

	/** Compare against the last snapshot; tabs that disappeared were closed. */
	private trackClosed() {
		if (this.switching) return;
		const ws = this.current();
		const now = this.takeSnapshot();
		if (ws) {
			for (const [id, v] of this.snapshot) {
				if (now.has(id) || this.movedIds.delete(id)) continue;
				const file = v.state?.state?.file;
				ws.closed = [
					{ state: v.state, title: v.title, at: Date.now() },
					...(ws.closed ?? []).filter((c) => !file || c.state?.state?.file !== file),
				].slice(0, CLOSED_KEPT);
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
		this.hover.hide();
		ws.closed = (ws.closed ?? []).filter((c) => c !== entry);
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

	private onRename(newPath: string, oldPath: string) {
		const fix = (p: string) => p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : p;
		/** Rewrite `state.state.file`; returns the new path if it changed. */
		const rewrite = (state: any): string | null => {
			const f = state?.state?.file;
			if (!f || fix(f) === f) return null;
			return (state.state.file = fix(f));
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
					if (leavesUnder(root).some((l: any) => l.isDeferred)) this.evict(ws.id);
				}
			}
			for (const c of ws.closed ?? []) {
				const nf = rewrite(c.state);
				if (nf) { c.title = basename(nf); changed = true; }
			}
		}
		if (changed) { this.persist(); this.render(); }
	}

	private onDelete(path: string) {
		const gone = (p?: string) => !!p && (p === path || p.startsWith(path + "/"));
		let changed = false;
		for (const ws of this.data.workspaces) {
			if (ws.id !== this.data.activeId && removeLeaves(ws, (l) => gone(l.state?.state?.file))) {
				this.evict(ws.id);
				changed = true;
			}
			if (ws.closed?.length) {
				const before = ws.closed.length;
				ws.closed = ws.closed.filter((c) => !gone(c.state?.state?.file));
				if (ws.closed.length !== before) changed = true;
			}
		}
		if (changed) { this.persist(); this.render(); }
	}

	// ============================================================
	// Duplicate warning
	// ============================================================

	private checkDuplicate(file: TFile | null) {
		if (!this.cfg.duplicateWarning || !file || this.switching || Date.now() < this.quietUntil) return;
		if (this.lastWarned === file.path) return;
		const hits: { ws: Workspace; id: string }[] = [];
		for (const ws of this.visible()) {
			if (ws.id === this.data.activeId) continue;
			const t = this.tabInfo(ws).find((t) => t.file === file.path);
			if (t) hits.push({ ws, id: t.id });
		}
		if (!hits.length) { this.lastWarned = null; return; }
		this.lastWarned = file.path;
		const names = hits.map((h) => `"${h.ws.name}"`).join(", ");
		const notice = new Notice(createFragment((f) => {
			f.createDiv({ text: `"${file.basename}" is also open in ${names}.` });
			const row = f.createDiv({ cls: "zen-ws-notice-actions" });
			row.createEl("button", { text: `Go to ${hits[0].ws.name}` }).onclick = async (e) => {
				e.stopPropagation();
				notice.hide();
				// Close this duplicate, then jump to the existing tab.
				const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
				if (leaf && (leaf.view as any)?.file?.path === file.path) {
					this.movedIds.add((leaf as any).id);
					leaf.detach();
				}
				await this.jumpToTab(hits[0].ws, hits[0].id);
			};
			row.createEl("button", { text: "Keep both" }).onclick = (e) => { e.stopPropagation(); notice.hide(); };
		}), 8000);
	}

	// ============================================================
	// Time tracking
	// ============================================================

	private tickTime() {
		if (!this.cfg.trackTime || this.switching) return;
		if (!document.hasFocus() || Date.now() - this.lastActivity > IDLE_AFTER_MS) return;
		const ws = this.current();
		if (!ws) return;
		const k = dayKey(new Date());
		ws.time ??= {};
		ws.time[k] = (ws.time[k] ?? 0) + TIME_TICK_S;
		if (Date.now() - this.lastSave > TIME_SAVE_EVERY_MS) this.persist();
	}

	private pruneTime() {
		const cutoff = dayKey(new Date(Date.now() - TIME_DAYS_KEPT * DAY_MS));
		for (const ws of this.data.workspaces) {
			for (const k of Object.keys(ws.time ?? {})) if (k < cutoff) delete ws.time![k];
		}
	}

	private timeStats(ws: Workspace): { today: number; week: number } {
		const t = ws.time ?? {};
		let week = 0;
		for (let i = 0; i < 7; i++) week += t[dayKey(new Date(Date.now() - i * DAY_MS))] ?? 0;
		return { today: t[dayKey(new Date())] ?? 0, week };
	}

	// ============================================================
	// Appearance
	// ============================================================

	readAppearance(): { theme: string; mode: string } {
		const a = this.app as any;
		return { theme: a.customCss?.theme ?? "", mode: a.vault.getConfig("theme") ?? "obsidian" };
	}

	installedThemes(): string[] {
		return Object.keys((this.app as any).customCss?.themes ?? {}).sort((x, y) => x.localeCompare(y));
	}

	async setDefaultThemeFromCurrent() {
		this.data.defaultAppearance = this.readAppearance();
		await this.persist();
		new Notice(`Default theme set to "${this.data.defaultAppearance.theme || "Obsidian default"}".`);
	}

	/** Apply a workspace's theme / light-dark mode / accent, falling back to the defaults. */
	applyAppearance(ws: Workspace) {
		const a = this.app as any;
		const def = this.data.defaultAppearance ?? this.readAppearance();
		const theme = ws.appearance?.theme ?? def.theme;
		const mode = ws.appearance?.mode ?? def.mode;
		const cur = this.readAppearance();
		try {
			if (theme !== cur.theme) a.customCss?.setTheme?.(theme);
			if (mode !== cur.mode) {
				if (typeof a.changeTheme === "function") a.changeTheme(mode);
				else if (typeof a.setTheme === "function") a.setTheme(mode);
				else { a.vault.setConfig("theme", mode); a.updateTheme?.(); }
			}
		} catch (e) {
			console.error("Zen Workspaces: couldn't apply theme", e);
		}
		this.applyAccent(ws.appearance?.accent);
	}

	/**
	 * If the live theme/mode no longer matches what the current workspace would apply
	 * (user changed it in Obsidian's Appearance settings), store it on the workspace.
	 * Our own switches leave live == expected, so they're ignored.
	 */
	private adoptAppearance() {
		if (this.switching) return;
		const ws = this.current();
		if (!ws) return;
		const def = this.data.defaultAppearance ?? this.readAppearance();
		const cur = this.readAppearance();
		const ap: Appearance = { ...(ws.appearance ?? {}) };
		let changed = false;
		if (cur.theme !== (ap.theme ?? def.theme)) {
			if (cur.theme === def.theme) delete ap.theme; else ap.theme = cur.theme;
			changed = true;
		}
		if (cur.mode !== (ap.mode ?? def.mode)) {
			if (cur.mode === def.mode) delete ap.mode; else ap.mode = cur.mode;
			changed = true;
		}
		if (!changed) return;
		ws.appearance = ap;
		void this.persist();
	}

	/** Override Obsidian's accent with the workspace color (if enabled). */
	private applyAccent(hex?: string) {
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
		this.applyAccent(this.current()?.appearance?.accent);
		this.render();
	}

	// ============================================================
	// Switch effects
	// ============================================================

	private rootEl(): HTMLElement | undefined {
		return (this.app.workspace.rootSplit as any)?.containerEl;
	}

	private animateMain(dir: number) {
		const el = this.rootEl();
		if (!el) return;
		window.clearTimeout(this.animTimer);
		el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev");
		void el.offsetWidth; // restart the animation
		el.addClass(dir > 0 ? "zen-ws-enter-next" : "zen-ws-enter-prev");
		this.animTimer = window.setTimeout(() => el.removeClass("zen-ws-enter-next", "zen-ws-enter-prev"), 300);
	}

	private flash(ws: Workspace) {
		this.flashEl?.remove();
		const r = this.rootEl()?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
		const el = document.body.createDiv({ cls: "zen-ws-flash" });
		el.setCssProps({ left: `${r.left + r.width / 2}px`, top: `${r.top + r.height * 0.42}px` });
		tint(el, ws);
		renderIcon(el.createDiv({ cls: "zen-ws-flash-icon" }), ws);
		el.createDiv({ cls: "zen-ws-flash-name", text: ws.name });
		this.flashEl = el;
		window.setTimeout(() => { el.remove(); if (this.flashEl === el) this.flashEl = null; }, 1000);
	}

	// ============================================================
	// Backups
	// ============================================================

	private get backupDir() {
		return `${this.manifest.dir}/backups`;
	}

	/** Write a timestamped snapshot of all workspaces, keeping the newest BACKUPS_KEPT. Never throws. */
	async backup(reason: string) {
		try {
			const ad = this.app.vault.adapter;
			if (!(await ad.exists(this.backupDir))) await ad.mkdir(this.backupDir);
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
		new Notice("Workspaces backed up.");
	}

	/** Backup file paths, newest first. */
	async listBackups(): Promise<string[]> {
		const ad = this.app.vault.adapter;
		if (!(await ad.exists(this.backupDir))) return [];
		const { files } = await ad.list(this.backupDir);
		return files.filter((f) => f.endsWith(".json")).sort().reverse();
	}

	/** Replace all workspaces with a backup's (plugin settings are kept). */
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
			this.unloadAll();
			this.data = Object.assign(defaultData(), parsed, { settings: this.data.settings });
			this.pruneTime();
			if (!this.current() || this.current()!.archived) {
				const first = this.visible()[0] ?? this.data.workspaces[0];
				if (first.archived) delete first.archived;
				this.data.activeId = first.id;
			}
			this.touchMru(this.data.activeId!);
			await this.enter(this.current()!);
			this.lastWritten = "";
			await this.persist();
			new Notice(`Restored ${plural(this.data.workspaces.length, "workspace")} from backup.`);
		} catch (e) {
			console.error("Zen Workspaces: restore failed", e);
			new Notice("Restore failed (see console). Your previous state was backed up first.");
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
		this.statusEl.setText(ws ? `◆ ${ws.name}` : "");
		this.renderStrip();
	}

	private renderStrip() {
		const ribbon: HTMLElement | undefined = (this.app.workspace.leftRibbon as any)?.containerEl;
		if (!ribbon) return;
		if (this.stripEl?.parentElement !== ribbon) {
			this.stripEl?.remove();
			const strip = createDiv({ cls: "zen-ws-strip" });
			const actions = ribbon.querySelector(":scope > .side-dock-actions");
			if (actions) actions.insertAdjacentElement("afterend", strip);
			else ribbon.appendChild(strip);
			strip.addEventListener("wheel", (e: WheelEvent) => {
				e.preventDefault();
				if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
				const now = Date.now();
				if (now - this.lastWheel < WHEEL_COOLDOWN_MS) return;
				this.lastWheel = now;
				this.cycle((e.deltaY || e.deltaX) > 0 ? 1 : -1);
			}, { passive: false });
			this.stripEl = strip;
		}
		const strip = this.stripEl!;
		strip.empty();
		for (const ws of this.visible()) this.renderButton(strip, ws);
		const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add", attr: { "aria-label": "New workspace" } });
		setIcon(add, "plus");
		add.onclick = () => this.createWorkspace();
	}

	private renderButton(strip: HTMLElement, ws: Workspace) {
		const btn = strip.createDiv({ cls: "zen-ws-btn" });
		btn.toggleClass("is-active", ws.id === this.data.activeId);
		btn.toggleClass("has-color", !!ws.appearance?.accent);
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

		// Drag this icon to reorder.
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

		// Drop onto this icon: reorder, move a tab here, or open a file here.
		const clear = () => btn.removeClass("drop-before", "drop-after", "drop-into");
		const dropAfter = (e: DragEvent) => { const r = btn.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
		btn.addEventListener("dragover", (e) => {
			const kind = this.dragKind();
			if (!kind) return;
			e.preventDefault();
			e.stopPropagation();
			setDropEffect(e);
			clear();
			if (kind === "reorder") { if (this.dragWsId !== ws.id) btn.addClass(dropAfter(e) ? "drop-after" : "drop-before"); }
			else if (kind === "file" || ws.id !== this.data.activeId) btn.addClass("drop-into");
		});
		btn.addEventListener("dragleave", clear);
		btn.addEventListener("drop", (e) => {
			const kind = this.dragKind();
			if (!kind) return;
			e.preventDefault();
			e.stopPropagation();
			clear();
			if (kind === "reorder") this.reorder(this.dragWsId!, ws, dropAfter(e));
			else if (kind === "tab") this.moveLeafTo(this.draggedLeaf!, ws);
			else this.openFileIn(this.draggedFile!, ws);
			this.dragWsId = null;
			this.draggedLeaf = null;
			this.draggedFile = null;
		});
	}

	private dragKind(): "reorder" | "tab" | "file" | null {
		return this.dragWsId ? "reorder" : this.draggedLeaf ? "tab" : this.draggedFile ? "file" : null;
	}

	private showMenu(ws: Workspace, e: MouseEvent) {
		this.hover.hide();
		new Menu()
			.addItem((i) => i.setTitle("Edit workspace…").setIcon("pencil").onClick(() => this.editWorkspace(ws)))
			.addItem((i) => i.setTitle("Duplicate…").setIcon("copy").onClick(() => this.duplicateWorkspace(ws)))
			.addItem((i) => i.setTitle("Move up").setIcon("arrow-up").onClick(() => this.moveWorkspace(ws, -1)))
			.addItem((i) => i.setTitle("Move down").setIcon("arrow-down").onClick(() => this.moveWorkspace(ws, 1)))
			.addSeparator()
			.addItem((i) => i.setTitle("Archive").setIcon("archive").onClick(() => this.setArchived(ws, true)))
			.addItem((i) => i.setTitle("Delete workspace").setIcon("trash").onClick(() => this.deleteWorkspace(ws)))
			.showAtMouseEvent(e);
	}

	// ============================================================
	// Commands
	// ============================================================

	private registerCommands() {
		const cmd = (id: string, name: string, callback: () => unknown) => this.addCommand({ id, name, callback });
		const onCurrent = (fn: (ws: Workspace) => unknown) => () => { const ws = this.current(); if (ws) fn(ws); };

		cmd("switch", "Switch workspace / find open tab…", () => new WorkspaceSuggest(this.app, this).open());
		cmd("recent", "Switch to last-used workspace (hold modifier for list)", () => this.recent.trigger());
		cmd("next", "Next workspace", () => this.cycle(1));
		cmd("previous", "Previous workspace", () => this.cycle(-1));
		for (let n = 1; n <= 9; n++) {
			cmd(`switch-${n}`, `Switch to workspace ${n}`, () => { const ws = this.visible()[n - 1]; if (ws) this.switchTo(ws.id); });
		}

		cmd("new", "New workspace", () => this.createWorkspace());
		cmd("duplicate", "Duplicate current workspace", onCurrent((ws) => this.duplicateWorkspace(ws)));
		cmd("edit", "Edit current workspace", onCurrent((ws) => this.editWorkspace(ws)));
		cmd("archive", "Archive current workspace", onCurrent((ws) => this.setArchived(ws, true)));
		cmd("delete", "Delete current workspace", onCurrent((ws) => this.deleteWorkspace(ws)));

		cmd("move-tab", "Move current tab to workspace…", () => new WorkspaceSuggest(this.app, this, (ws) => {
			const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
			if (leaf) this.moveLeafTo(leaf, ws);
		}).open());
		cmd("reopen-closed", "Reopen recently closed tab in this workspace…", onCurrent((ws) => {
			const list = this.closedTabs(ws);
			if (list.length === 0) new Notice("No recently closed tabs in this workspace.");
			else new ClosedSuggest(this.app, list, (c) => this.reopenClosed(ws, c)).open();
		}));
		cmd("close-unpinned", "Close all unpinned tabs in this workspace", () => this.closeUnpinned());

		cmd("backup-now", "Back up workspaces now", () => this.backupNow());
		cmd("restore", "Restore workspaces from backup…", async () => {
			const files = await this.listBackups();
			if (files.length === 0) new Notice("No backups yet.");
			else new BackupSuggest(this.app, files, (f) => this.restoreBackup(f)).open();
		});
		cmd("set-default-theme", "Use current Obsidian theme as the default for workspaces", () => this.setDefaultThemeFromCurrent());
	}
}

// ============================================================
// Hover card (tabs + recently closed, clickable)
// ============================================================

class HoverCard {
	private el: HTMLElement | null = null;
	private hideTimer = 0;
	constructor(private plugin: ZenWorkspaces) {}

	show(anchor: HTMLElement, ws: Workspace) {
		this.hide();
		if (anchor.isConnected) this.el = this.build(anchor, ws);
	}

	/** Hide after a short grace period, so the mouse can travel from the icon into the card. */
	scheduleHide() {
		window.clearTimeout(this.hideTimer);
		this.hideTimer = window.setTimeout(() => this.hide(), 140);
	}

	hide() {
		window.clearTimeout(this.hideTimer);
		this.el?.remove();
		this.el = null;
	}

	private build(anchor: HTMLElement, ws: Workspace): HTMLElement {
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
		const row = (list: HTMLElement, icon: string | null, title: string, onClick: () => void) => {
			const li = list.createEl("li");
			if (icon) setIcon(li.createSpan({ cls: "zen-ws-hover-icon" }), icon);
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
			top: `${Math.max(8, Math.min(r.top - 8, window.innerHeight - el.offsetHeight - 8))}px`,
		});
		return el;
	}
}

// ============================================================
// Recent (MRU) switcher
// ============================================================

/**
 * Tap the hotkey: jump to the last-used workspace. Keep the modifier held and tap again:
 * an overlay lists workspaces by recency; release to switch. Arrows move, Esc cancels.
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
		window.addEventListener("blur", this.end);
		this.showTimer = window.setTimeout(() => this.render(), 180);
	}

	end = () => {
		if (!this.active) return;
		this.active = false;
		window.clearTimeout(this.showTimer);
		window.removeEventListener("keyup", this.onKeyUp, true);
		window.removeEventListener("keydown", this.onKeyDown, true);
		window.removeEventListener("blur", this.end);
		this.el?.remove();
		this.el = null;
	};

	private onKeyUp = (e: KeyboardEvent) => {
		if (e.ctrlKey || e.altKey || e.metaKey) return;
		const ws = this.list[this.idx];
		this.end();
		if (ws) this.plugin.switchTo(ws.id);
	};

	private onKeyDown = (e: KeyboardEvent) => {
		const action = ({
			Escape: this.end,
			ArrowDown: () => this.move(1),
			ArrowUp: () => this.move(-1),
			Enter: () => {
				const ws = this.list[this.idx];
				this.end();
				if (ws) this.plugin.switchTo(ws.id);
			},
		} as Record<string, () => void>)[e.key];
		if (!action) return;
		e.preventDefault();
		e.stopPropagation();
		action();
	};

	private move(d: number) {
		this.idx = (this.idx + d + this.list.length) % this.list.length;
		this.render();
	}

	private render() {
		window.clearTimeout(this.showTimer);
		this.el ??= document.body.createDiv({ cls: "zen-ws-recent" });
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
			row.onclick = () => { this.end(); this.plugin.switchTo(ws.id); };
		});
	}
}

// ============================================================
// Modals
// ============================================================

/** Workspace picker. Without onPick it switches, and typing also finds open tabs across workspaces. */
type SwitchItem = { kind: "ws"; ws: Workspace } | { kind: "tab"; ws: Workspace; tab: TabEntry };

class WorkspaceSuggest extends SuggestModal<SwitchItem> {
	constructor(app: App, private plugin: ZenWorkspaces, private onPick?: (ws: Workspace) => void) {
		super(app);
		this.setPlaceholder(onPick ? "Move tab to workspace…" : "Switch workspace, or type to find an open tab…");
		this.setInstructions([
			{ command: "1–9", purpose: "jump" },
			{ command: "↵", purpose: onPick ? "move here" : "switch" },
			{ command: "esc", purpose: "close" },
		]);
		// Number keys jump straight to a workspace while the search box is empty.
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
			if (this.onPick) continue;
			for (const tab of this.plugin.tabInfo(ws)) {
				const t = tab.type !== "empty" ? match(tab.title) : null;
				if (t) scored.push({ item: { kind: "tab", ws, tab }, score: t.score });
			}
		}
		return scored.sort((a, b) => b.score - a.score).slice(0, 50).map((s) => s.item);
	}

	renderSuggestion(item: SwitchItem, el: HTMLElement) {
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

	onChooseSuggestion(item: SwitchItem) {
		if (item.kind === "tab") this.plugin.jumpToTab(item.ws, item.tab.id);
		else if (this.onPick) this.onPick(item.ws);
		else this.plugin.switchTo(item.ws.id);
	}
}

/** Simple filterable picker over a fixed list. */
class ListSuggest<T> extends SuggestModal<T> {
	constructor(
		app: App, placeholder: string, private items: T[],
		private label: (t: T) => string, private sub: ((t: T) => string) | null, private onPick: (t: T) => void,
	) {
		super(app);
		this.setPlaceholder(placeholder);
	}
	getSuggestions(q: string) {
		const s = q.toLowerCase();
		return this.items.filter((t) => this.label(t).toLowerCase().includes(s));
	}
	renderSuggestion(t: T, el: HTMLElement) {
		el.createDiv({ text: this.label(t) });
		if (this.sub) el.createDiv({ cls: "zen-ws-meta", text: this.sub(t) });
	}
	onChooseSuggestion(t: T) {
		this.onPick(t);
	}
}

class BackupSuggest extends ListSuggest<string> {
	constructor(app: App, files: string[], onPick: (f: string) => void) {
		super(app, "Pick a backup to restore (your current state is backed up first)…", files, backupLabel, null, onPick);
	}
}

class ClosedSuggest extends ListSuggest<ClosedTab> {
	constructor(app: App, items: ClosedTab[], onPick: (c: ClosedTab) => void) {
		super(app, "Reopen a recently closed tab…", items, (c) => c.title, (c) => ago(c.at), onPick);
	}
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

// ------------------------------------------------------------
// Edit dialog: name, icon picker, color, theme, light/dark
// ------------------------------------------------------------

interface WorkspaceForm {
	name: string;
	icon: string;
	appearance: Appearance;
}

const USE_DEFAULT = "__default__";

function editWorkspaceDialog(plugin: ZenWorkspaces, title: string, init: WorkspaceForm): Promise<WorkspaceForm | null> {
	return new Promise((resolve) => new WorkspaceEditModal(plugin, title, init, resolve).open());
}

class WorkspaceEditModal extends Modal {
	private form: WorkspaceForm;
	private done = false;
	private previewEl!: HTMLElement;
	private gridEl!: HTMLElement;
	private swatchesEl!: HTMLElement;
	private iconInput!: HTMLInputElement;
	private query = "";
	private readonly allIcons = getIconIds().filter((id) => id.startsWith("lucide-"));

	constructor(private plugin: ZenWorkspaces, private heading: string, init: WorkspaceForm, private resolve: (f: WorkspaceForm | null) => void) {
		super(plugin.app);
		this.form = { name: init.name, icon: init.icon, appearance: { ...init.appearance } };
	}

	onOpen() {
		this.modalEl.addClass("zen-ws-edit");
		this.titleEl.setText(this.heading);
		const c = this.contentEl;
		const ap = this.form.appearance;

		this.previewEl = c.createDiv({ cls: "zen-ws-preview" });

		new Setting(c).setName("Name").addText((t) => {
			t.setPlaceholder("e.g. Study").setValue(this.form.name).onChange((v) => { this.form.name = v; this.updatePreview(); });
			t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") this.submit(); });
			window.setTimeout(() => { t.inputEl.focus(); t.inputEl.select(); }, 0);
		});

		new Setting(c)
			.setName("Icon")
			.setDesc("Pick one below, or type an emoji. Clear it to show initials.")
			.addText((t) => {
				this.iconInput = t.inputEl;
				t.inputEl.addClass("zen-ws-icon-text");
				t.setPlaceholder("emoji or icon").setValue(stripLucide(this.form.icon)).onChange((v) => {
					this.form.icon = v.trim();
					this.updatePreview();
					this.renderGrid();
				});
			})
			.addExtraButton((b) => b.setIcon("x").setTooltip("Use initials").onClick(() => this.setIcon("")));
		const search = c.createEl("input", { cls: "zen-ws-icon-search", attr: { type: "search", placeholder: `Search ${this.allIcons.length} icons…` } });
		search.addEventListener("input", () => { this.query = search.value.trim().toLowerCase(); this.renderGrid(); });
		this.gridEl = c.createDiv({ cls: "zen-ws-icon-grid" });

		new Setting(c).setName("Color").setDesc("Tints the workspace icon and (if enabled in settings) Obsidian's accent.");
		this.swatchesEl = c.createDiv({ cls: "zen-ws-swatches" });

		const def = this.plugin.data.defaultAppearance;
		new Setting(c)
			.setName("Theme")
			.setDesc("Switches when you enter this workspace.")
			.addDropdown((d) => {
				const themes = this.plugin.installedThemes();
				d.addOption(USE_DEFAULT, `Use default (${def?.theme || "Obsidian default"})`);
				d.addOption("", "Obsidian default");
				for (const t of themes) d.addOption(t, t);
				if (ap.theme && !themes.includes(ap.theme)) d.addOption(ap.theme, `${ap.theme} (not installed)`);
				d.setValue(ap.theme ?? USE_DEFAULT).onChange((v) => (ap.theme = v === USE_DEFAULT ? undefined : v));
			});
		new Setting(c).setName("Light / dark").addDropdown((d) => d
			.addOption("", `Use default (${def?.mode === "moonstone" ? "light" : "dark"})`)
			.addOption("obsidian", "Dark")
			.addOption("moonstone", "Light")
			.setValue(ap.mode ?? "")
			.onChange((v) => (ap.mode = v || undefined)));

		new Setting(c)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => b.setButtonText("Save").setCta().onClick(() => this.submit()));

		this.renderGrid();
		this.renderSwatches();
		this.updatePreview();
	}

	onClose() {
		this.contentEl.empty();
		if (!this.done) this.resolve(null);
	}

	private submit() {
		if (!this.form.name.trim()) { new Notice("Name can't be empty."); return; }
		const { theme, mode, accent } = this.form.appearance;
		const appearance: Appearance = {};
		if (theme !== undefined) appearance.theme = theme;
		if (mode) appearance.mode = mode;
		if (accent) appearance.accent = accent;
		this.done = true;
		this.resolve({ name: this.form.name.trim(), icon: this.form.icon.trim(), appearance });
		this.close();
	}

	private setIcon(icon: string) {
		this.form.icon = icon;
		this.iconInput.value = stripLucide(icon);
		this.updatePreview();
		this.renderGrid();
	}

	private setColor(accent?: string) {
		this.form.appearance.accent = accent;
		this.renderSwatches();
		this.updatePreview();
	}

	private updatePreview() {
		const ws = { name: this.form.name.trim() || "Workspace", icon: this.form.icon, appearance: this.form.appearance };
		const el = this.previewEl;
		el.empty();
		tint(el, ws);
		chip(el, ws, "mod-large");
		el.createDiv({ cls: "zen-ws-preview-name", text: ws.name });
	}

	private renderGrid() {
		const grid = this.gridEl;
		grid.empty();
		const ids = this.query
			? this.allIcons.filter((id) => id.includes(this.query))
			: POPULAR_ICONS.map((n) => `lucide-${n}`).filter((id) => this.allIcons.includes(id));
		const selected = stripLucide(this.form.icon);
		for (const id of ids.slice(0, 120)) {
			const cell = grid.createDiv({ cls: "zen-ws-icon-cell", attr: { "aria-label": stripLucide(id) } });
			setIcon(cell, id);
			cell.toggleClass("is-selected", stripLucide(id) === selected);
			cell.onclick = () => this.setIcon(id);
		}
		if (ids.length === 0) grid.createDiv({ cls: "zen-ws-icon-empty", text: "No icons match." });
		else if (ids.length > 120) grid.createDiv({ cls: "zen-ws-icon-empty", text: `+${ids.length - 120} more, keep typing…` });
	}

	private renderSwatches() {
		const el = this.swatchesEl;
		el.empty();
		const current = this.form.appearance.accent?.toLowerCase();

		const none = el.createDiv({ cls: "zen-ws-swatch mod-none", attr: { "aria-label": "No color" } });
		setIcon(none, "ban");
		none.toggleClass("is-selected", !current);
		none.onclick = () => this.setColor(undefined);

		for (const c of PRESET_COLORS) {
			const s = el.createDiv({ cls: "zen-ws-swatch", attr: { "aria-label": c } });
			s.setCssProps({ "--ws-color": c });
			s.toggleClass("is-selected", current === c);
			s.onclick = () => this.setColor(c);
		}

		const isCustom = !!current && !PRESET_COLORS.includes(current);
		const custom = el.createEl("label", { cls: "zen-ws-swatch mod-custom", attr: { "aria-label": "Custom color" } });
		if (isCustom) { custom.addClass("is-selected"); custom.setCssProps({ "--ws-color": current! }); }
		else setIcon(custom, "pipette");
		const input = custom.createEl("input", { attr: { type: "color" } });
		input.value = current || "#7c3aed";
		input.addEventListener("change", () => this.setColor(input.value));
	}
}

// ============================================================
// Settings tab
// ============================================================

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

		/** Run an action, then redraw this tab. */
		const then = (fn: () => unknown) => async () => { await fn(); this.display(); };
		const wsRow = (ws: Workspace) => {
			const row = new Setting(c).setName(ws.name).setDesc(p.summary(ws));
			tint(row.settingEl, ws);
			row.settingEl.prepend(chip(createDiv(), ws));
			return row;
		};
		const toggle = (name: string, desc: string, key: BoolSetting) =>
			new Setting(c).setName(name).setDesc(desc).addToggle((t) => t.setValue(s[key]).onChange(async (v) => {
				s[key] = v;
				await p.persist();
				p.refresh();
			}));

		new Setting(c).setName("Workspaces").setHeading();
		const vis = p.visible();
		vis.forEach((ws, i) => wsRow(ws)
			.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(then(() => p.moveWorkspace(ws, -1))))
			.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === vis.length - 1).onClick(then(() => p.moveWorkspace(ws, 1))))
			.addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(then(() => p.editWorkspace(ws))))
			.addExtraButton((b) => b.setIcon("copy").setTooltip("Duplicate").onClick(then(() => p.duplicateWorkspace(ws))))
			.addExtraButton((b) => b.setIcon("archive").setTooltip("Archive").onClick(then(() => p.setArchived(ws, true))))
			.addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(then(() => p.deleteWorkspace(ws)))));
		new Setting(c).addButton((b) => b.setButtonText("New workspace").setCta().onClick(then(() => p.createWorkspace(false))));

		const archived = p.data.workspaces.filter((w) => w.archived);
		if (archived.length) {
			new Setting(c).setName("Archived").setHeading();
			for (const ws of archived) {
				wsRow(ws)
					.addButton((b) => b.setButtonText("Unarchive").onClick(then(() => p.setArchived(ws, false))))
					.addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(then(() => p.deleteWorkspace(ws))));
			}
		}

		new Setting(c).setName("Switching").setHeading();
		toggle("Hover card", "Show a workspace's tabs when you hover its icon. Click a tab to jump straight to it.", "hoverCard");
		toggle("Duplicate tab warning", "Warn when you open a note that's already open in another workspace.", "duplicateWarning");
		toggle("Show name on switch", "Briefly flash the workspace name in the middle of the screen.", "flashName");
		toggle("Switch animation", "A quick slide/fade of the tab area so switching reads as moving.", "animate");
		toggle("Per-workspace sidebars", "Each workspace remembers which sidebar panels are showing, whether the sidebars are collapsed, and their width.", "perWorkspaceSidebars");
		new Setting(c)
			.setName("Keep workspaces loaded")
			.setDesc("How many recently used workspaces stay loaded in the background, so switching back is instant and keeps undo history. Higher uses more memory. 0 = reload tabs on every switch.")
			.addSlider((sl) => sl.setLimits(0, 8, 1).setValue(s.keepLoaded).setDynamicTooltip().onChange(async (v) => {
				s.keepLoaded = v;
				p.trimCache();
				await p.persist();
			}));

		new Setting(c).setName("Appearance").setHeading();
		toggle("Use workspace color as accent", "Also recolor Obsidian's accent (links, buttons, checkboxes).", "colorAsAccent");
		const def = p.data.defaultAppearance;
		new Setting(c)
			.setName("Default theme")
			.setDesc(`Workspaces without their own theme use: ${def?.theme || "Obsidian default"} (${def?.mode === "moonstone" ? "light" : "dark"}).`)
			.addButton((b) => b.setButtonText("Use current theme").onClick(then(() => p.setDefaultThemeFromCurrent())));

		new Setting(c).setName("Time").setHeading();
		toggle("Track time per workspace", "Counts active time (Obsidian focused, not idle for 3+ min). Shown in the hover card, switcher and here.", "trackTime");

		new Setting(c).setName("Backups").setHeading();
		new Setting(c)
			.setName("Automatic backups")
			.setDesc(`Taken on startup, every 30 min while you work, and before deleting or restoring. The newest ${BACKUPS_KEPT} are kept.`)
			.addButton((b) => b.setButtonText("Back up now").onClick(then(() => p.backupNow())));
		const list = c.createDiv();
		p.listBackups().then((files) => {
			if (!list.isConnected) return;
			if (files.length === 0) { list.createDiv({ cls: "setting-item-description", text: "No backups yet." }); return; }
			for (const f of files.slice(0, 10)) {
				new Setting(list).setName(backupLabel(f)).addButton((b) => b.setButtonText("Restore").onClick(async () => {
					const ok = await confirmDialog(this.app, "Restore this backup?",
						`Workspaces will be replaced with the ones from ${backupLabel(f)}. Your current state is backed up first.`, "Restore");
					if (ok) await then(() => p.restoreBackup(f))();
				}));
			}
			if (files.length > 10) {
				list.createDiv({ cls: "setting-item-description", text: `…and ${files.length - 10} older (use the "Restore workspaces from backup…" command).` });
			}
		});
	}
}

// ============================================================
// Layout helpers (operate on serialized layout JSON)
// ============================================================

function rid() {
	return Math.random().toString(36).slice(2, 10);
}

function blankLeaf(id = rid()) {
	return { id, type: "leaf", state: { type: "empty", state: {} } };
}

/** A main-area layout with a single empty tab. */
function emptyMain(): { main: any; active: string } {
	const leaf = blankLeaf();
	return {
		main: { id: rid(), type: "split", direction: "vertical", children: [{ id: rid(), type: "tabs", children: [leaf] }] },
		active: leaf.id,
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

function eachLeaf(node: any, cb: (leaf: any) => void) {
	if (!node) return;
	if (node.type === "leaf") cb(node);
	else for (const c of node.children ?? []) eachLeaf(c, cb);
}

/** Make `leafId` the selected tab in its tab group. */
function selectInLayout(node: any, leafId: string) {
	if (!node) return;
	if (node.type === "tabs") {
		const i = node.children.findIndex((c: any) => c.id === leafId);
		if (i >= 0) node.currentTab = i;
	}
	for (const c of node.children ?? []) selectInLayout(c, leafId);
}

/** Remove saved leaves matching `pred` from a workspace. Returns true if anything was removed. */
function removeLeaves(ws: Workspace, pred: (leaf: any) => boolean): boolean {
	let removed = false;
	const walk = (n: any) => {
		if (!n) return;
		if (n.type !== "tabs") { for (const c of n.children ?? []) walk(c); return; }
		const before = n.children.length;
		n.children = n.children.filter((c: any) => !(c.type === "leaf" && pred(c)));
		if (n.children.length === before) return;
		removed = true;
		if (n.children.length === 0) n.children.push(blankLeaf());
		n.currentTab = Math.min(n.currentTab ?? 0, n.children.length - 1);
	};
	walk(ws.main);
	if (removed) {
		const ids: string[] = [];
		eachLeaf(ws.main, (l) => ids.push(l.id));
		if (!ws.active || !ids.includes(ws.active)) ws.active = ids[0] ?? null;
	}
	return removed;
}

/** Deep-copy a layout with fresh ids; returns the old→new id map. */
function cloneWithNewIds(node: any): { node: any; ids: Map<string, string> } {
	const ids = new Map<string, string>();
	const copy = structuredClone(node);
	const walk = (n: any) => {
		if (typeof n?.id === "string" && n.type) { const nid = rid(); ids.set(n.id, nid); n.id = nid; }
		for (const c of n?.children ?? []) walk(c);
	};
	walk(copy);
	return { node: copy, ids };
}

// --- sidebars (live objects; relies on Obsidian internals, so everything is guarded) ---

function tabGroups(split: any): any[] {
	return (split?.children ?? []).filter((g: any) => Array.isArray(g.children));
}

function sideState(split: any): SideState | undefined {
	if (!split) return undefined;
	return {
		collapsed: !!split.collapsed,
		size: typeof split.size === "number" ? split.size : undefined,
		active: tabGroups(split).map((g) => g.children?.[g.currentTab]?.view?.getViewType?.() ?? null),
	};
}

function applySideState(split: any, st?: SideState) {
	if (!split || !st) return;
	const groups = tabGroups(split);
	st.active.forEach((type, i) => {
		const g = groups[i];
		if (!g || !type) return;
		const idx = g.children.findIndex((l: any) => l.view?.getViewType?.() === type);
		if (idx < 0 || idx === g.currentTab) return;
		if (typeof g.selectTab === "function") g.selectTab(g.children[idx]);
		else g.selectTabIndex?.(idx);
	});
	if (st.size && typeof split.setSize === "function" && Math.abs((split.size ?? 0) - st.size) > 1) split.setSize(st.size);
	if (st.collapsed !== !!split.collapsed) {
		if (st.collapsed) split.collapse?.();
		else split.expand?.();
	}
}

// --- background workspaces / tab state (Obsidian internals, guarded) ---

/** All leaves under a layout item, including ones not attached to the page. */
function leavesUnder(node: any, out: WorkspaceLeaf[] = []): WorkspaceLeaf[] {
	if (node instanceof WorkspaceLeaf) out.push(node);
	else for (const c of node?.children ?? []) leavesUnder(c, out);
	return out;
}

/** Fully unload a detached main area, the way Obsidian's clearLayout does. */
async function unloadRoot(root: any) {
	try {
		await Promise.all(leavesUnder(root).map((l: any) => Promise.resolve(l.open?.(null)).catch(() => {})));
		root.component?.unload?.();
	} catch (e) {
		console.error("Zen Workspaces: couldn't unload background workspace", e);
	}
	root.containerEl?.remove?.();
}

/**
 * Apply scroll/cursor once the view has rendered, then once more shortly after,
 * because the editor can re-measure (and jump back to the top) right after being put back on the page.
 */
function setEState(leaf: WorkspaceLeaf, s: any) {
	const apply = () => { try { leaf.setEphemeralState(s); } catch { /* ignore */ } };
	window.requestAnimationFrame(apply);
	window.setTimeout(apply, 150);
}

/** Explorer drags only allow copy/link, tab drags allow move; a drop is refused unless dropEffect is allowed. */
function setDropEffect(e: DragEvent) {
	if (!e.dataTransfer) return;
	const allowed = e.dataTransfer.effectAllowed.toLowerCase();
	e.dataTransfer.dropEffect = /move|all|uninitialized/.test(allowed) ? "move" : allowed.includes("copy") ? "copy" : "link";
}

// ============================================================
// Small helpers
// ============================================================

type HasLook = { name: string; icon: string; appearance?: Appearance };

/** Set the workspace color variable on an element (chips etc. inside inherit it). */
function tint(el: HTMLElement, ws: HasLook) {
	el.setCssProps({ "--ws-color": ws.appearance?.accent ?? "" });
}

/** A rounded icon chip for a workspace. */
function chip(parent: HTMLElement, ws: HasLook, cls = ""): HTMLElement {
	const el = parent.createDiv({ cls: `zen-ws-chip ${cls}`.trim() });
	renderIcon(el, ws);
	return el;
}

function renderIcon(el: HTMLElement, ws: HasLook) {
	el.empty();
	if (ws.icon) {
		setIcon(el, ws.icon);
		if (!el.querySelector("svg")) el.setText(ws.icon); // emoji / text
		return;
	}
	el.setText(ws.name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "?");
}

function leafTitle(leaf: any): string {
	const s = leaf.state ?? {};
	if (s.title) return s.title;
	if (s.state?.file) return basename(s.state.file);
	return s.type === "empty" ? "New tab" : s.type ?? "Tab";
}

const basename = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");
const stripLucide = (id: string) => id.replace(/^lucide-/, "");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function timestamp(): string {
	const d = new Date();
	return `${dayKey(d)}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

function fmtDur(sec: number): string {
	const m = Math.floor(sec / 60);
	return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}

function ago(at: number): string {
	const mins = Math.round((Date.now() - at) / 60_000);
	return mins < 1 ? "just now" : `${fmtDur(mins * 60)} ago`;
}

/** "…/2026-11-30_14-05-33_auto.json" → "2026-11-30 14:05:33 · auto" */
function backupLabel(f: string): string {
	const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)_(.+)\.json$/.exec(f);
	return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} · ${m[5]}` : f.split("/").pop()!;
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
		h = (max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
	}
	return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}
